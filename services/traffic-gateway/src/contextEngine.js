const crypto = require('crypto');
const {
  MAX_TRAINING_YEARS,
  DEFAULT_REQUIRED_CREDITS,
  URGENCY_WEIGHTS,
  classifyPersona,
  getCreditPolicy,
} = require('./academicRules');

const CACHE_TTL_SECONDS = 300;
const LOCK_TTL_MS = 5000;
const POLL_INTERVAL_MS = 50;
const MAX_WAIT_MS = 600;

function generatePseudonymId(studentId, salt = 'edupulse-ctx-salt') {
  const hash = crypto
    .createHash('sha256')
    .update(`${String(studentId)}:${salt}`)
    .digest('hex')
    .slice(0, 6);
  return `STU_SESSION_${hash}`;
}

function buildUrgencyForCourse(item, transcriptMap) {
  const historyEntry = transcriptMap.get(item.subjectCode);
  const studentHistory = historyEntry ? historyEntry.status : 'NOT_TAKEN';

  const urgencyTags = [];
  if (item.isRetake || studentHistory === 'FAILED') {
    urgencyTags.push('RETAKE_MANDATORY');
  }
  if (item.isPrerequisiteBlocker) {
    urgencyTags.push('PREREQUISITE_BLOCKER');
  }
  if (item.isGraduationGate) {
    urgencyTags.push('GRADUATION_GATE');
  }
  if (item.isCoreCurrentTerm) {
    urgencyTags.push('CORE_CURRENT_TERM');
  }
  if (urgencyTags.length === 0) {
    urgencyTags.push('ELECTIVE_FILLER');
  }

  const urgencyScore = urgencyTags.reduce(
    (sum, tag) => sum + (URGENCY_WEIGHTS[tag] || 0),
    0
  );

  return {
    subjectCode: item.subjectCode,
    courseName: item.courseName,
    credits: Number(item.credits || 3),
    urgencyScore,
    urgencyTags,
    studentHistory,
    coRequisites: Array.isArray(item.coRequisites) ? item.coRequisites : [],
    linkedLabRequired: Boolean(item.linkedLabRequired),
  };
}

/**
 * Pure CPU computation of StaticContext (0 LLM, deterministic, < 15ms).
 * @param {object} profileData
 * @param {object} [options]
 * @returns {object}
 */
function computeStaticContext(profileData, options = {}) {
  const generatedAt = options.generatedAt || new Date().toISOString();
  const salt = options.salt || 'edupulse-ctx-salt';

  if (!profileData || !profileData.studentId) {
    return {
      schemaVersion: '1.0.0',
      contextStatus: 'FAILED',
      isStale: true,
      generatedAt,
      missingReasons: ['STUDENT_PROFILE_MISSING'],
      staticContext: null,
    };
  }

  const rawMetrics = profileData.profileMetrics || {};
  const studyYears = Number(rawMetrics.studyYears ?? 1);
  const maxTrainingYears = Number(rawMetrics.maxTrainingYears ?? MAX_TRAINING_YEARS);
  const accumulatedCredits = Number(rawMetrics.accumulatedCredits ?? 0);
  const requiredCreditsToGraduate = Number(
    rawMetrics.requiredCreditsToGraduate ?? DEFAULT_REQUIRED_CREDITS
  );

  const profileMetrics = {
    admissionYear: Number(rawMetrics.admissionYear ?? 2024),
    studyYears,
    maxTrainingYears,
    remainingMaxYears: Number(
      rawMetrics.remainingMaxYears ?? Math.max(0, maxTrainingYears - studyYears)
    ),
    accumulatedCredits,
    requiredCreditsToGraduate,
    remainingCreditsToGraduate: Number(
      rawMetrics.remainingCreditsToGraduate ??
        Math.max(0, requiredCreditsToGraduate - accumulatedCredits)
    ),
    delayedSemesters: Number(rawMetrics.delayedSemesters ?? 0),
    gpa: rawMetrics.gpa !== undefined ? rawMetrics.gpa : null,
  };

  const { primaryPersona, personaTags } = classifyPersona(profileMetrics);
  const policyBounds = getCreditPolicy(primaryPersona);

  const enrolledCourses = Array.isArray(profileData.enrolledCourses)
    ? profileData.enrolledCourses
    : [];
  const currentEnrolledCredits = enrolledCourses.reduce(
    (sum, c) => sum + Number(c.credits || 0),
    0
  );

  const missingReasons = [];
  const hasTranscript = Array.isArray(profileData.transcript) && !profileData.missingTranscript;
  const hasRoadmap = Array.isArray(profileData.roadmap) && !profileData.missingTranscript;

  if (!hasTranscript) missingReasons.push('TRANSCRIPT_UNAVAILABLE');
  if (!hasRoadmap) missingReasons.push('CURRICULUM_UNAVAILABLE');

  const isPartial = missingReasons.length > 0;
  let mustTakeCourses = [];

  if (!isPartial) {
    const enrolledSubjects = new Set(enrolledCourses.map((c) => c.subjectCode));
    const transcriptMap = new Map(
      profileData.transcript.map((t) => [t.subjectCode, t])
    );

    mustTakeCourses = profileData.roadmap
      .filter((item) => {
        if (enrolledSubjects.has(item.subjectCode)) return false;
        const hist = transcriptMap.get(item.subjectCode);
        return !hist || hist.status !== 'PASSED';
      })
      .map((item) => buildUrgencyForCourse(item, transcriptMap))
      .sort((a, b) => b.urgencyScore - a.urgencyScore);
  }

  return {
    schemaVersion: '1.0.0',
    contextStatus: isPartial ? 'PARTIAL' : 'READY',
    isStale: false,
    generatedAt,
    ...(missingReasons.length > 0 ? { missingReasons } : {}),
    staticContext: {
      pseudonymId: generatePseudonymId(profileData.studentId, salt),
      profileMetrics,
      primaryPersona,
      personaTags,
      creditPolicy: {
        minCredits: policyBounds.minCredits,
        maxCredits: policyBounds.maxCredits,
        currentEnrolledCredits,
      },
      mustTakeCourses,
      enrolledCourses,
    },
  };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function createContextEngine({
  redis,
  mockBackendUrl,
  logger = console,
  salt = process.env.PSEUDONYM_SALT || 'edupulse-ctx-salt',
  fetchImpl = global.fetch,
}) {
  const getCacheKey = (studentId) => `advisor:static_ctx:${studentId}`;
  const getLockKey = (studentId) => `edupulse:lock:ctx:${studentId}`;

  async function safeRedisGet(key) {
    if (!redis) return null;
    try {
      return await redis.get(key);
    } catch (err) {
      logger.warn(`[ContextEngine] Redis GET failed for ${key}: ${err.message}`);
      return null;
    }
  }

  async function safeRedisSet(key, val, ...args) {
    if (!redis) return null;
    try {
      return await redis.set(key, val, ...args);
    } catch (err) {
      logger.warn(`[ContextEngine] Redis SET failed for ${key}: ${err.message}`);
      return null;
    }
  }

  async function invalidateStaticContext(studentId) {
    if (!redis || !studentId) return 0;
    try {
      return await redis.del(getCacheKey(studentId));
    } catch (err) {
      logger.warn(`[ContextEngine] Redis DEL failed for ${studentId}: ${err.message}`);
      return 0;
    }
  }

  async function fetchStudentProfile(studentId) {
    const url = `${mockBackendUrl.replace(/\/$/, '')}/api/students/${encodeURIComponent(studentId)}/profile`;
    const response = await fetchImpl(url, { signal: AbortSignal.timeout(2000) });
    if (response.status === 404) {
      return null;
    }
    if (!response.ok) {
      throw new Error(`Profile API HTTP ${response.status}`);
    }
    return response.json();
  }

  async function getOrBuildStaticContext(studentId, options = {}) {
    const cacheKey = getCacheKey(studentId);
    const lockKey = getLockKey(studentId);

    if (!options.forceRefresh) {
      const cached = await safeRedisGet(cacheKey);
      if (cached) {
        try {
          return JSON.parse(cached);
        } catch (_) {
          // Corrupted cache entry; fall through to rebuild
        }
      }
    }

    // Acquire Single-Flight Lock (EC-09)
    let lockAcquired = true;
    if (redis) {
      try {
        const res = await redis.set(lockKey, '1', 'NX', 'PX', LOCK_TTL_MS);
        lockAcquired = res === 'OK';
      } catch (err) {
        logger.warn(`[ContextEngine] Lock acquire error for ${studentId}: ${err.message}`);
        lockAcquired = true; // Degrade gracefully if Redis is unavailable
      }
    }

    if (!lockAcquired) {
      const deadline = Date.now() + MAX_WAIT_MS;
      while (Date.now() < deadline) {
        await sleep(POLL_INTERVAL_MS);
        const polled = await safeRedisGet(cacheKey);
        if (polled) {
          try {
            return JSON.parse(polled);
          } catch (_) {
            break;
          }
        }
      }
      return {
        schemaVersion: '1.0.0',
        contextStatus: 'BUILDING',
        isStale: false,
        generatedAt: new Date().toISOString(),
        staticContext: null,
      };
    }

    try {
      const profile = await fetchStudentProfile(studentId);
      const result = computeStaticContext(profile, { salt });
      if (result.contextStatus === 'READY' || result.contextStatus === 'PARTIAL') {
        await safeRedisSet(cacheKey, JSON.stringify(result), 'EX', CACHE_TTL_SECONDS);
      }
      return result;
    } catch (err) {
      logger.error(`[ContextEngine] Failed to build context for ${studentId}: ${err.message}`);
      return {
        schemaVersion: '1.0.0',
        contextStatus: 'FAILED',
        isStale: true,
        generatedAt: new Date().toISOString(),
        missingReasons: ['PROFILE_SERVICE_TIMEOUT'],
        staticContext: null,
      };
    } finally {
      if (redis) {
        try {
          await redis.del(lockKey);
        } catch (_) {
          // Lock expires automatically via PX
        }
      }
    }
  }

  function prewarmStaticContext(studentId) {
    if (!studentId) return;
    getOrBuildStaticContext(studentId).catch((err) => {
      logger.warn(`[ContextEngine] Pre-warm error for ${studentId}: ${err.message}`);
    });
  }

  return {
    getOrBuildStaticContext,
    prewarmStaticContext,
    invalidateStaticContext,
  };
}

module.exports = {
  CACHE_TTL_SECONDS,
  LOCK_TTL_MS,
  POLL_INTERVAL_MS,
  MAX_WAIT_MS,
  generatePseudonymId,
  computeStaticContext,
  createContextEngine,
};
