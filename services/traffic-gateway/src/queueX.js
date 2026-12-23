const crypto = require('crypto');
const { evaluateCourseConflicts } = require('./conflictMatrix');
const { computeStaticContext } = require('./contextEngine');
const { recordSlotSample } = require('./olsForecast');

const QUEUE_X_PREFIX = 'edupulse:queue_x:';
const QUEUE_X_SUBJECTS_KEY = 'edupulse:queue_x:subjects';
const QUEUE_X_SEQ_KEY = 'edupulse:queue_x:seq';
const QUEUE_X_DISPATCH_LOGS_KEY = 'edupulse:queue_x:dispatch_logs';
const STUDENT_TICKET_PREFIX = 'edupulse:student_ticket:';
const TICKET_LOCK_PREFIX = 'edupulse:lock:ticket:';

const PERSONA_RANK_MAP = {
  CRITICAL_DELAYED: 1,
  GRADUATING_SENIOR: 2,
  EARLY_GRADUATION: 3,
  ACADEMIC_WARNING: 3,
  STANDARD_PROGRESS: 4,
  ON_TRACK: 4,
  FRESHMAN: 5,
};

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Deterministic 15-digit SeniorityScore (lower score = higher priority in Redis ZSET).
 * Safe within IEEE-754 MAX_SAFE_INTEGER (9,007,199,254,740,991).
 */
function computeSeniorityScore({
  primaryPersona = 'STANDARD_PROGRESS',
  delayedSemesters = 0,
  admissionYear = 2024,
  remainingCreditsToGraduate = 130,
  arrivalSeq = 1,
}) {
  const p = String(PERSONA_RANK_MAP[primaryPersona] || 4);
  const d = String(99 - Math.min(99, Math.max(0, Number(delayedSemesters || 0)))).padStart(2, '0');
  const y = String(Math.abs(Number(admissionYear || 2024)) % 100).padStart(2, '0');
  const c = String(Math.min(999, Math.max(0, Number(remainingCreditsToGraduate ?? 130)))).padStart(3, '0');
  const s = String(Math.min(9999999, Math.max(1, Number(arrivalSeq)))).padStart(7, '0');

  return Number(`${p}${d}${y}${c}${s}`);
}

function createQueueXManager({
  redis,
  mockBackendUrl,
  contextEngine,
  admission,
  logger = console,
  fetchImpl = global.fetch,
}) {
  const baseUrl = mockBackendUrl.replace(/\/$/, '');
  const getQueueKey = (subjectCode) => `${QUEUE_X_PREFIX}${subjectCode}`;
  const getTicketKey = (studentId, subjectCode) => `${STUDENT_TICKET_PREFIX}${studentId}:${subjectCode}`;
  const getLockKey = (studentId, subjectCode) => `${TICKET_LOCK_PREFIX}${studentId}:${subjectCode}`;

  async function fetchCourses() {
    const res = await fetchImpl(`${baseUrl}/api/courses`, { signal: AbortSignal.timeout(3000) });
    if (!res.ok) throw new Error(`Courses API HTTP ${res.status}`);
    return res.json();
  }

  async function fetchStudentProfile(studentId) {
    const res = await fetchImpl(`${baseUrl}/api/students/${encodeURIComponent(studentId)}/profile`, {
      signal: AbortSignal.timeout(3000),
    });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`Profile API HTTP ${res.status}`);
    return res.json();
  }

  async function readTicket(studentId, subjectCode) {
    const raw = await redis.get(getTicketKey(studentId, subjectCode));
    if (!raw) return null;
    try {
      return JSON.parse(raw);
    } catch (_) {
      return null;
    }
  }

  async function writeTicket(ticket) {
    await redis.set(getTicketKey(ticket.studentId, ticket.subjectCode), JSON.stringify(ticket));
  }

  async function formatExistingTicketResponse(ticket, idempotent) {
    const queueKey = getQueueKey(ticket.subjectCode);
    const [zrank, totalInQueue] = await Promise.all([
      redis.zrank(queueKey, ticket.studentId),
      redis.zcard(queueKey),
    ]);
    return {
      ...ticket,
      rank: zrank !== null ? zrank + 1 : null,
      totalInQueue: Number(totalInQueue || 0),
      idempotent,
    };
  }

  /**
   * Join Phase 2 Overflow Queue X with atomic idempotency (EC-02).
   */
  async function joinQueueX({ studentId, subjectCode, preferredCourseId = null }) {
    const cleanStudentId = String(studentId).trim();
    const cleanSubject = String(subjectCode).trim();
    const lockKey = getLockKey(cleanStudentId, cleanSubject);

    // Fast path check
    const existingFast = await readTicket(cleanStudentId, cleanSubject);
    if (
      existingFast &&
      (existingFast.status === 'WAITING_QUEUE_X' || existingFast.status === 'SKIPPED_ELIGIBILITY')
    ) {
      return formatExistingTicketResponse(existingFast, true);
    }

    // Acquire short distributed lock so concurrent double-clicks issue exactly 1 ticket & 1 INCR
    let lockAcquired = false;
    const lockDeadline = Date.now() + 600;
    while (Date.now() < lockDeadline) {
      const res = await redis.set(lockKey, '1', 'NX', 'PX', 3000);
      if (res === 'OK') {
        lockAcquired = true;
        break;
      }
      await sleep(25);
      const polled = await readTicket(cleanStudentId, cleanSubject);
      if (
        polled &&
        (polled.status === 'WAITING_QUEUE_X' || polled.status === 'SKIPPED_ELIGIBILITY')
      ) {
        return formatExistingTicketResponse(polled, true);
      }
    }

    if (!lockAcquired) {
      const lockErr = new Error('Concurrent Queue X join in progress, please retry');
      lockErr.statusCode = 409;
      throw lockErr;
    }

    try {
      // Double-check inside lock
      const existing = await readTicket(cleanStudentId, cleanSubject);
      if (
        existing &&
        (existing.status === 'WAITING_QUEUE_X' || existing.status === 'SKIPPED_ELIGIBILITY')
      ) {
        return formatExistingTicketResponse(existing, true);
      }

      let staticCtx = null;
      if (contextEngine) {
        const ctxBundle = await contextEngine.getOrBuildStaticContext(cleanStudentId);
        staticCtx = ctxBundle ? ctxBundle.staticContext : null;
      }

      const metrics = (staticCtx && staticCtx.profileMetrics) || {};
      const primaryPersona = (staticCtx && staticCtx.primaryPersona) || 'STANDARD_PROGRESS';
      const arrivalSeq = await redis.incr(QUEUE_X_SEQ_KEY);

      const seniorityScore = computeSeniorityScore({
        primaryPersona,
        delayedSemesters: metrics.delayedSemesters ?? 0,
        admissionYear: metrics.admissionYear ?? 2024,
        remainingCreditsToGraduate: metrics.remainingCreditsToGraduate ?? 130,
        arrivalSeq,
      });

      const now = new Date().toISOString();
      const ticket = {
        ticketId: `QX-${crypto.randomUUID().slice(0, 8)}`,
        studentId: cleanStudentId,
        subjectCode: cleanSubject,
        preferredCourseId,
        primaryPersona,
        seniorityScore,
        arrivalSeq,
        status: 'WAITING_QUEUE_X',
        skipReason: null,
        skippedCourseId: null,
        createdAt: now,
        updatedAt: now,
      };

      const queueKey = getQueueKey(cleanSubject);
      await redis.zadd(queueKey, seniorityScore, cleanStudentId);
      await redis.sadd(QUEUE_X_SUBJECTS_KEY, cleanSubject);
      await writeTicket(ticket);

      return formatExistingTicketResponse(ticket, false);
    } finally {
      if (lockAcquired) {
        await redis.del(lockKey).catch(() => {});
      }
    }
  }

  async function getQueueXStatus(studentId) {
    const cleanStudentId = String(studentId).trim();
    const subjects = await redis.smembers(QUEUE_X_SUBJECTS_KEY);
    const tickets = [];

    for (const subjectCode of subjects) {
      const ticket = await readTicket(cleanStudentId, subjectCode);
      if (!ticket) continue;
      const formatted = await formatExistingTicketResponse(ticket, false);
      delete formatted.idempotent;
      tickets.push(formatted);
    }
    return tickets;
  }

  async function leaveQueueX(studentId, subjectCode) {
    const cleanStudentId = String(studentId).trim();
    const cleanSubject = String(subjectCode).trim();
    const removed = await redis.zrem(getQueueKey(cleanSubject), cleanStudentId);
    const existing = await readTicket(cleanStudentId, cleanSubject);
    if (existing) {
      existing.status = 'WITHDRAWN';
      existing.updatedAt = new Date().toISOString();
      await writeTicket(existing);
    }
    return { success: true, removed: removed > 0, studentId: cleanStudentId, subjectCode: cleanSubject };
  }

  /**
   * EC-03: Auto-withdraw student from Queue X when registered for any group of subjectCode.
   */
  async function autoWithdrawQueueX(studentId, subjectCode) {
    if (!studentId || !subjectCode) return { withdrawn: false };
    const cleanStudentId = String(studentId).trim();
    const cleanSubject = String(subjectCode).trim();
    const removed = await redis.zrem(getQueueKey(cleanSubject), cleanStudentId);
    const existing = await readTicket(cleanStudentId, cleanSubject);
    if (existing && existing.status !== 'DISPATCHED') {
      existing.status = 'WITHDRAWN';
      existing.updatedAt = new Date().toISOString();
      await writeTicket(existing);
    }
    if (contextEngine) {
      await contextEngine.invalidateStaticContext(cleanStudentId);
    }
    return { withdrawn: removed > 0 || Boolean(existing) };
  }

  /**
   * EC-04 & EC-05: Validate fresh eligibility before assigning a seat from Queue X.
   */
  async function validateAssignmentEligibility(studentId, targetCourseId, preloaded = {}) {
    const courses = preloaded.courses || (await fetchCourses());
    const coursesMap = preloaded.coursesMap || new Map(courses.map((c) => [c.courseId, c]));
    const targetCourse = coursesMap.get(targetCourseId);

    if (!targetCourse) {
      return {
        eligible: false,
        reasons: [`Không tìm thấy lớp học phần ${targetCourseId}`],
        conflictReport: { hasConflict: true, conflicts: [] },
      };
    }

    const profile = preloaded.profile || (await fetchStudentProfile(studentId));
    if (!profile) {
      return {
        eligible: false,
        reasons: [`Không tìm thấy hồ sơ sinh viên ${studentId}`],
        conflictReport: { hasConflict: true, conflicts: [] },
      };
    }

    const ctxBundle = computeStaticContext(profile);
    const isPartial = ctxBundle.contextStatus === 'PARTIAL';
    const passedSubjects = new Set(
      Array.isArray(profile.transcript)
        ? profile.transcript.filter((t) => t.status === 'PASSED').map((t) => t.subjectCode)
        : []
    );

    const conflictReport = evaluateCourseConflicts(targetCourse, ctxBundle.staticContext, coursesMap, {
      passedSubjects,
      isPartial,
    });

    return {
      eligible: !conflictReport.hasConflict,
      reasons: conflictReport.conflicts.map((c) => c.reason),
      conflictReport,
    };
  }

  /**
   * Dynamic Dispatcher: expand course slots and dispatch Queue X in chunks <= gatewayBatchSize (EC-07).
   */
  async function expandAndDispatch(courseId, addSlots, options = {}) {
    const startedAt = Date.now();
    const delta = Number(addSlots);
    if (!Number.isInteger(delta) || delta < 1) {
      throw new Error('addSlots must be a positive integer');
    }

    // 1. Expand slots on Mock Backend
    const patchRes = await fetchImpl(`${baseUrl}/api/admin/courses/${encodeURIComponent(courseId)}/slots`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ addSlots: delta }),
      signal: AbortSignal.timeout(4000),
    });
    const patchData = await patchRes.json();
    if (!patchRes.ok || !patchData.course) {
      throw new Error(patchData.error || `Failed to expand slots for ${courseId}`);
    }

    const expandedCourse = patchData.course;
    const subjectCode = expandedCourse.subjectCode;
    await redis.del(`course:${courseId}:full`);

    // 2. Determine gatewayBatchSize (EC-07)
    const rawBatchSize = options.batchSizeOverride || (admission ? admission.getBatchSize() : 10);
    const gatewayBatchSize = Math.max(1, Number(rawBatchSize || 10));

    // 3. Read ranked candidates from Queue X
    const queueKey = getQueueKey(subjectCode);
    const zEntries = await redis.zrange(queueKey, 0, -1, 'WITHSCORES');
    const candidates = [];
    for (let i = 0; i < zEntries.length; i += 2) {
      candidates.push({
        studentId: zEntries[i],
        seniorityScore: Number(zEntries[i + 1]),
        rank: Math.floor(i / 2) + 1,
      });
    }

    const allCourses = await fetchCourses();
    const coursesMap = new Map(allCourses.map((c) => [c.courseId, c]));

    const eligibleQueue = [];
    const skipped = [];

    for (const cand of candidates) {
      if (eligibleQueue.length >= delta) break;

      const check = await validateAssignmentEligibility(cand.studentId, courseId, {
        courses: allCourses,
        coursesMap,
      });

      if (!check.eligible) {
        const skipReason = check.reasons.join(' | ') || 'Không đủ điều kiện học vụ';
        const ticket = (await readTicket(cand.studentId, subjectCode)) || {
          ticketId: `QX-${cand.studentId}`,
          studentId: cand.studentId,
          subjectCode,
          seniorityScore: cand.seniorityScore,
        };
        ticket.status = 'SKIPPED_ELIGIBILITY';
        ticket.skipReason = skipReason;
        ticket.skippedCourseId = courseId;
        ticket.updatedAt = new Date().toISOString();
        await writeTicket(ticket);

        skipped.push({
          studentId: cand.studentId,
          rank: cand.rank,
          seniorityScore: cand.seniorityScore,
          reason: skipReason,
        });
        continue;
      }

      eligibleQueue.push(cand);
    }

    // 4. Dispatch in sequential chunks <= gatewayBatchSize (EC-07)
    const pacingDelayMs = Number(options.pacingDelayMs ?? 30);
    const dispatchWorker = async (cand) => {
      try {
        const regRes = await fetchImpl(`${baseUrl}/api/register`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ studentId: cand.studentId, courseId }),
          signal: AbortSignal.timeout(4000),
        });
        const regData = await regRes.json();
        if (regRes.ok) {
          await redis.zrem(queueKey, cand.studentId);
          const ticket = await readTicket(cand.studentId, subjectCode);
          if (ticket) {
            ticket.status = 'DISPATCHED';
            ticket.dispatchedCourseId = courseId;
            ticket.skipReason = null;
            ticket.skippedCourseId = null;
            ticket.updatedAt = new Date().toISOString();
            await writeTicket(ticket);
          }
          if (contextEngine) {
            await contextEngine.invalidateStaticContext(cand.studentId);
          }
          return { ok: true, studentId: cand.studentId, rank: cand.rank, position: regData.position };
        }
        return { ok: false, studentId: cand.studentId, rank: cand.rank, error: regData.error || `HTTP ${regRes.status}` };
      } catch (err) {
        return { ok: false, studentId: cand.studentId, rank: cand.rank, error: err.message };
      }
    };

    let batchesExecuted = 0;
    let batchSizes = [];
    let chunkResults = [];
    if (admission && typeof admission.dispatchInBatches === 'function') {
      const batchSummary = await admission.dispatchInBatches(
        eligibleQueue,
        dispatchWorker,
        pacingDelayMs,
        gatewayBatchSize
      );
      batchesExecuted = batchSummary.batchesExecuted;
      batchSizes = batchSummary.batchSizes;
      chunkResults = batchSummary.results;
    } else {
      for (let i = 0; i < eligibleQueue.length; i += gatewayBatchSize) {
        const chunk = eligibleQueue.slice(i, i + gatewayBatchSize);
        batchSizes.push(chunk.length);
        batchesExecuted += 1;
        chunkResults.push(...(await Promise.all(chunk.map(dispatchWorker))));
        if (i + gatewayBatchSize < eligibleQueue.length && pacingDelayMs > 0) {
          await sleep(pacingDelayMs);
        }
      }
    }

    const dispatched = [];
    for (const r of chunkResults) {
      if (r.ok) dispatched.push(r);
      else skipped.push({ studentId: r.studentId, rank: r.rank, reason: r.error });
    }

    if (dispatched.length > 0) {
      await recordSlotSample(redis, courseId, expandedCourse.enrolled + dispatched.length).catch(() => {});
    }

    const remainingInQueueX = await redis.zcard(queueKey);
    const report = {
      courseId,
      subjectCode,
      addedSlots: delta,
      newMaxSlots: expandedCourse.maxSlots,
      gatewayBatchSize,
      batchesExecuted,
      batchSizes,
      dispatched,
      skipped,
      remainingInQueueX: Number(remainingInQueueX || 0),
      dispatchDurationMs: Date.now() - startedAt,
      timestamp: new Date().toISOString(),
    };

    await redis.lpush(QUEUE_X_DISPATCH_LOGS_KEY, JSON.stringify(report));
    await redis.ltrim(QUEUE_X_DISPATCH_LOGS_KEY, 0, 19);
    logger.info(`[Dispatcher] ${courseId}: +${delta} slots -> ${dispatched.length} dispatched in ${batchesExecuted} batches (batchSize=${gatewayBatchSize})`);

    return report;
  }

  async function getQueueXOverview() {
    const subjects = await redis.smembers(QUEUE_X_SUBJECTS_KEY);
    const queues = {};

    for (const subjectCode of subjects) {
      const entries = await redis.zrange(getQueueKey(subjectCode), 0, -1, 'WITHSCORES');
      const items = [];
      for (let i = 0; i < entries.length; i += 2) {
        const studentId = entries[i];
        const score = Number(entries[i + 1]);
        const ticket = await readTicket(studentId, subjectCode);
        items.push({
          rank: Math.floor(i / 2) + 1,
          studentId,
          primaryPersona: ticket ? ticket.primaryPersona : 'STANDARD_PROGRESS',
          seniorityScore: score,
          status: ticket ? ticket.status : 'WAITING_QUEUE_X',
          skipReason: ticket ? ticket.skipReason : null,
          skippedCourseId: ticket ? ticket.skippedCourseId : null,
        });
      }
      queues[subjectCode] = items;
    }

    const rawLogs = await redis.lrange(QUEUE_X_DISPATCH_LOGS_KEY, 0, 9);
    const recentDispatches = rawLogs
      .map((s) => {
        try {
          return JSON.parse(s);
        } catch (_) {
          return null;
        }
      })
      .filter(Boolean);

    return { queues, recentDispatches };
  }

  return {
    joinQueueX,
    getQueueXStatus,
    leaveQueueX,
    autoWithdrawQueueX,
    validateAssignmentEligibility,
    expandAndDispatch,
    getQueueXOverview,
  };
}

module.exports = {
  QUEUE_X_PREFIX,
  QUEUE_X_SUBJECTS_KEY,
  QUEUE_X_SEQ_KEY,
  STUDENT_TICKET_PREFIX,
  PERSONA_RANK_MAP,
  computeSeniorityScore,
  createQueueXManager,
};
