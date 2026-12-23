// Traffic Shaping Gateway — Main Entry Point
// EduPulse Microservice Gateway (Batch + 2-Phase Token + Fallback)

const express = require('express');
const Redis = require('ioredis');
const cors = require('cors');
const { v4: uuidv4 } = require('uuid');

const config = require('./config');
const proxyModule = require('./proxy');
const fallbackModule = require('./fallback');
const admissionModule = require('./admission');
const { createContextEngine } = require('./contextEngine');
const { evaluateCourseConflicts, normalizeSchedule } = require('./conflictMatrix');
const { internalAuth } = require('./middleware/internalAuth');
const { createQueueXManager, QUEUE_X_PREFIX } = require('./queueX');
const {
    recordSlotSample,
    computeOlsForecast,
    computeLoadBalancedWeights,
} = require('./olsForecast');

const app = express();
app.use(cors());
app.use(express.json());

// Initialize Redis client — fail-fast mode with offline queue disabled
const redis = new Redis(config.REDIS_URL, {
    maxRetriesPerRequest: 3,
    retryStrategy: (times) => Math.min(times * 100, 2000),
    enableOfflineQueue: false, // Fail immediately when Redis is down, allowing fallback middleware to handle cleanly
});

const logger = console;

// Initialize proxy, fallback & context engine
const proxy = proxyModule(logger);
const fallback = fallbackModule(redis, proxy, logger);
const contextEngine = createContextEngine({
    redis,
    mockBackendUrl: config.MOCK_BACKEND_URL,
    logger,
});

// Dynamically load queue & token modules
let queue = null;
let token = null;
let admission = null;

try {
    const queueModule = require('./queue');
    const tokenModule = require('./token');
    queue = queueModule(redis, config);
    token = tokenModule(redis, config);
    admission = admissionModule(redis, queue, token, logger);

    // Start background admission loop
    admission.startAdmissionLoop();
    logger.info('Admission loop initialized');
} catch (err) {
    logger.warn('queue.js or token.js failed to load (running in standby mode):', err.message);
    if (err.stack && !err.message.includes('Cannot find module')) {
        logger.warn(err.stack); // Full stack trace if it's a code bug inside queue.js/token.js
    }
}

const queueX = createQueueXManager({
    redis,
    mockBackendUrl: config.MOCK_BACKEND_URL,
    contextEngine,
    admission,
    logger,
});

async function buildLiveSnapshot(studentId, staticContext = null, contextStatus = 'READY') {
    const coursesRes = await fetch(`${config.MOCK_BACKEND_URL}/api/courses`, {
        signal: AbortSignal.timeout(3000),
    });
    if (!coursesRes.ok) {
        throw new Error(`Mock backend /api/courses HTTP ${coursesRes.status}`);
    }
    const courses = await coursesRes.json();
    const coursesMap = new Map(courses.map((c) => [c.courseId, c]));

    let passedSubjects = null;
    const isPartial = contextStatus === 'PARTIAL';
    if (studentId && staticContext && !isPartial) {
        try {
            const profRes = await fetch(
                `${config.MOCK_BACKEND_URL}/api/students/${encodeURIComponent(studentId)}/profile`,
                { signal: AbortSignal.timeout(2000) }
            );
            if (profRes.ok) {
                const prof = await profRes.json();
                if (Array.isArray(prof.transcript)) {
                    passedSubjects = new Set(
                        prof.transcript.filter((t) => t.status === 'PASSED').map((t) => t.subjectCode)
                    );
                }
            }
        } catch (_) {
            // Fall back to conflict check without passedSubjects if profile lookup fails
        }
    }

    const fifoLengthsMap = new Map();
    const forecastsMap = new Map();
    let hasFullOrQueueX = false;

    await Promise.all(
        courses.map(async (c) => {
            const fifoLen = queue && fallback.getStatus() ? await queue.getQueueLength(c.courseId) : 0;
            fifoLengthsMap.set(c.courseId, Number(fifoLen || 0));
            const forecast = fallback.getStatus()
                ? await computeOlsForecast(redis, c.courseId, c.maxSlots, c.enrolled)
                : null;
            forecastsMap.set(c.courseId, forecast);
            if (c.enrolled >= c.maxSlots) hasFullOrQueueX = true;
        })
    );

    const weightsMap = computeLoadBalancedWeights(courses, fifoLengthsMap, forecastsMap);

    const coursesLive = await Promise.all(
        courses.map(async (c) => {
            const isFull = c.enrolled >= c.maxSlots;
            const queueMode = isFull ? 'PHASE_2_OVERFLOW_QUEUE_X' : 'PHASE_1_FIFO';
            const qxKey = `${QUEUE_X_PREFIX}${c.subjectCode}`;
            let qxTotal = 0;
            let qxRank = null;
            if (fallback.getStatus()) {
                const [total, rank] = await Promise.all([
                    redis.zcard(qxKey),
                    studentId ? redis.zrank(qxKey, String(studentId)) : Promise.resolve(null),
                ]);
                qxTotal = Number(total || 0);
                qxRank = rank !== null ? rank + 1 : null;
                if (qxTotal > 0) hasFullOrQueueX = true;
            }

            const sched = normalizeSchedule(c);
            const conflictReport = staticContext
                ? evaluateCourseConflicts(c, staticContext, coursesMap, { passedSubjects, isPartial })
                : { hasConflict: false, conflicts: [] };

            return {
                courseId: c.courseId,
                subjectCode: c.subjectCode || c.courseId.split('_')[0],
                courseName: c.courseName,
                groupCode: c.groupCode || 'N01',
                credits: Number(c.credits || 3),
                enrolled: Number(c.enrolled || 0),
                maxSlots: Number(c.maxSlots || 1),
                queueMode,
                fifoLength: fifoLengthsMap.get(c.courseId) || 0,
                estimatedQueueXRank: qxRank,
                estimatedQueueXTotal: qxTotal,
                linkedLabCourseId: c.linkedLabCourseId || null,
                examSlot: c.examSlot || null,
                schedule: {
                    dayOfWeek: sched.dayOfWeek,
                    startPeriod: sched.startPeriod,
                    endPeriod: sched.endPeriod,
                    weeks: sched.weeks,
                    campus: sched.campus || 'TAN_PHONG',
                    room: c.room || '',
                },
                conflictReport: {
                    hasConflict: conflictReport.hasConflict,
                    conflicts: conflictReport.conflicts,
                },
                loadBalancedWeight: weightsMap.get(c.courseId) ?? 0,
                forecast: forecastsMap.get(c.courseId) ?? null,
            };
        })
    );

    return {
        fetchedAt: new Date().toISOString(),
        systemPhase: hasFullOrQueueX ? 'PEAK_OPEN' : 'PRE_REGISTRATION',
        coursesLive,
    };
}

// Start Redis health check loop
fallback.startHealthCheckLoop();

// ROUTES

// 0. Get Courses List (Proxy to Mock Backend for Student UI)
app.get('/api/courses', async (req, res) => {
    try {
        const url = `${config.MOCK_BACKEND_URL}/api/courses`;
        const response = await fetch(url, { signal: AbortSignal.timeout(3000) });
        const data = await response.json();
        res.status(response.status).json(data);
    } catch (err) {
        logger.error('Error fetching courses from mock backend:', err.message);
        res.status(502).json({ error: 'Failed to fetch course catalog' });
    }
});

// 0.5. Get Student Registrations List (Proxy to Mock Backend)
app.get('/api/registrations', async (req, res) => {
    try {
        const studentId = req.query.studentId;
        const url = studentId
            ? `${config.MOCK_BACKEND_URL}/api/registrations?studentId=${studentId}`
            : `${config.MOCK_BACKEND_URL}/api/registrations`;
        const response = await fetch(url, { signal: AbortSignal.timeout(3000) });
        const data = await response.json();
        res.status(response.status).json(data);
    } catch (err) {
        logger.error('Error fetching registrations from mock backend:', err.message);
        res.status(502).json({ error: 'Failed to fetch registrations' });
    }
});

// 0.6. Unregister / Drop Courses Proxy
app.delete('/api/unregister', async (req, res) => {
    try {
        const response = await fetch(`${config.MOCK_BACKEND_URL}/api/unregister`, {
            method: 'DELETE',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(req.body),
        });
        const data = await response.json();

        if (response.ok && data.success) {
            const { courseId, studentId } = req.body;
            if (studentId) {
                await contextEngine.invalidateStaticContext(studentId);
            }
            if (courseId) {
                await redis.del(`course:${courseId}:full`);
                logger.info(`🔄 [UNREGISTER] Cleared full cache for course ${courseId}`);
            } else {
                const fullKeys = await redis.keys('course:*:full');
                if (fullKeys.length > 0) {
                    await redis.del(...fullKeys);
                }
                logger.info('🔄 [UNREGISTER] Cleared all course full caches in Redis');
            }
        }

        res.status(response.status).json(data);
    } catch (err) {
        logger.error('Error in /api/unregister proxy:', err.message);
        res.status(502).json({ error: 'Failed to unregister courses' });
    }
});

// 0.7. Student Login (Proxy to Mock Backend)
app.post('/api/login', async (req, res) => {
    try {
        const url = `${config.MOCK_BACKEND_URL}/api/login`;
        const response = await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(req.body),
            signal: AbortSignal.timeout(5000),
        });
        const data = await response.json();
        if (response.ok && data && data.success) {
            contextEngine.prewarmStaticContext(data.studentId || req.body?.studentId);
        }
        res.status(response.status).json(data);
    } catch (err) {
        logger.error('Error proxying login to mock backend:', err.message);
        res.status(502).json({ error: 'Failed to connect to authentication service' });
    }
});

// 0.75. Internal Context Engine APIs (for Capacity Advisor / Study Advisor — Phase 0 Contract)
app.get('/internal/context/:studentId/static', internalAuth, async (req, res) => {
    try {
        const result = await contextEngine.getOrBuildStaticContext(req.params.studentId);
        res.json(result);
    } catch (err) {
        logger.error('Error in /internal/context/:studentId/static:', err.message);
        res.status(500).json({ error: err.message });
    }
});

app.get('/internal/context/:studentId/live-snapshot', internalAuth, async (req, res) => {
    try {
        const staticBundle = await contextEngine.getOrBuildStaticContext(req.params.studentId);
        const liveSnapshot = await buildLiveSnapshot(
            req.params.studentId,
            staticBundle.staticContext,
            staticBundle.contextStatus
        );
        res.json(liveSnapshot);
    } catch (err) {
        logger.error('Error in /internal/context/:studentId/live-snapshot:', err.message);
        res.status(500).json({ error: err.message });
    }
});

app.get('/internal/context/:studentId', internalAuth, async (req, res) => {
    try {
        const staticBundle = await contextEngine.getOrBuildStaticContext(req.params.studentId);
        const liveSnapshot = await buildLiveSnapshot(
            req.params.studentId,
            staticBundle.staticContext,
            staticBundle.contextStatus
        );
        res.json({
            ...staticBundle,
            liveSnapshot,
        });
    } catch (err) {
        logger.error('Error in /internal/context/:studentId:', err.message);
        res.status(500).json({ error: err.message });
    }
});

app.post('/internal/context/:studentId/execute-intent', internalAuth, async (req, res) => {
    try {
        const { intentCode } = req.body || {};
        const staticBundle = await contextEngine.getOrBuildStaticContext(req.params.studentId);
        const liveSnapshot = await buildLiveSnapshot(
            req.params.studentId,
            staticBundle.staticContext,
            staticBundle.contextStatus
        );
        const staticCtx = staticBundle.staticContext || {};
        const mustTake = Array.isArray(staticCtx.mustTakeCourses) ? staticCtx.mustTakeCourses : [];
        const coursesLive = Array.isArray(liveSnapshot.coursesLive) ? liveSnapshot.coursesLive : [];

        const cleanOptions = coursesLive.filter((c) => !c.conflictReport?.hasConflict && c.enrolled < c.maxSlots);
        res.json({
            intentCode: intentCode || 'ANALYZE_ROADMAP',
            source: 'DETERMINISTIC_CONTEXT_ENGINE',
            contextStatus: staticBundle.contextStatus,
            mustTakeCount: mustTake.length,
            topMustTake: mustTake.slice(0, 5),
            recommendedGroups: cleanOptions
                .sort((a, b) => (b.loadBalancedWeight || 0) - (a.loadBalancedWeight || 0))
                .slice(0, 5),
        });
    } catch (err) {
        logger.error('Error in /internal/context/:studentId/execute-intent:', err.message);
        res.status(500).json({ error: err.message });
    }
});

app.post('/internal/context/:studentId/simulate-schedule', internalAuth, async (req, res) => {
    try {
        const { candidateCourseIds = [] } = req.body || {};
        const staticBundle = await contextEngine.getOrBuildStaticContext(req.params.studentId);
        const coursesRes = await fetch(`${config.MOCK_BACKEND_URL}/api/courses`, {
            signal: AbortSignal.timeout(3000),
        });
        const allCourses = await coursesRes.json();
        const coursesMap = new Map(allCourses.map((c) => [c.courseId, c]));

        const baseStatic = staticBundle.staticContext || {
            creditPolicy: { minCredits: 12, maxCredits: 20, currentEnrolledCredits: 0 },
            enrolledCourses: [],
        };
        const simulatedStatic = {
            ...baseStatic,
            creditPolicy: { ...baseStatic.creditPolicy },
            enrolledCourses: [...(baseStatic.enrolledCourses || [])],
        };

        const conflicts = [];
        const simulatedCourses = [];

        for (const cid of candidateCourseIds) {
            const course = coursesMap.get(cid);
            if (!course) {
                conflicts.push({
                    courseId: cid,
                    type: 'COREQUISITE_MISSING',
                    withCourseId: cid,
                    reason: `Không tìm thấy lớp học phần ${cid}.`,
                });
                continue;
            }
            const report = evaluateCourseConflicts(course, simulatedStatic, coursesMap);
            if (report.hasConflict) {
                for (const item of report.conflicts) {
                    conflicts.push({ courseId: cid, ...item });
                }
            } else {
                const sched = normalizeSchedule(course);
                simulatedStatic.enrolledCourses.push({
                    courseId: course.courseId,
                    subjectCode: course.subjectCode,
                    courseName: course.courseName,
                    credits: course.credits,
                    examSlot: course.examSlot || null,
                    schedule: sched,
                });
                simulatedStatic.creditPolicy.currentEnrolledCredits += Number(course.credits || 0);
                simulatedCourses.push(course.courseId);
            }
        }

        res.json({
            valid: conflicts.length === 0,
            conflicts,
            totalCredits: simulatedStatic.creditPolicy.currentEnrolledCredits,
            simulatedCourses,
        });
    } catch (err) {
        logger.error('Error in /internal/context/:studentId/simulate-schedule:', err.message);
        res.status(500).json({ error: err.message });
    }
});

// 0.85. Phase 2 Overflow Queue X & Dynamic Dispatcher APIs
app.post('/api/queue-x/join', fallback.requireRedis, async (req, res) => {
    try {
        const { studentId, subjectCode, preferredCourseId } = req.body || {};
        if (!studentId || !subjectCode) {
            return res.status(400).json({ error: 'studentId and subjectCode are required' });
        }
        const ticket = await queueX.joinQueueX({ studentId, subjectCode, preferredCourseId });
        res.status(ticket.idempotent ? 200 : 201).json(ticket);
    } catch (err) {
        logger.error('Error in /api/queue-x/join:', err.message);
        res.status(err.statusCode || 500).json({ error: err.message });
    }
});

app.get('/api/queue-x/status/:studentId', fallback.requireRedis, async (req, res) => {
    try {
        const tickets = await queueX.getQueueXStatus(req.params.studentId);
        res.json({ studentId: req.params.studentId, tickets });
    } catch (err) {
        logger.error('Error in /api/queue-x/status/:studentId:', err.message);
        res.status(500).json({ error: err.message });
    }
});

app.delete('/api/queue-x/leave', fallback.requireRedis, async (req, res) => {
    try {
        const { studentId, subjectCode } = req.body || {};
        if (!studentId || !subjectCode) {
            return res.status(400).json({ error: 'studentId and subjectCode are required' });
        }
        const result = await queueX.leaveQueueX(studentId, subjectCode);
        res.json(result);
    } catch (err) {
        logger.error('Error in /api/queue-x/leave:', err.message);
        res.status(500).json({ error: err.message });
    }
});

app.post('/api/admin/courses/:courseId/expand-and-dispatch', fallback.requireRedis, async (req, res) => {
    try {
        const { addSlots, batchSizeOverride } = req.body || {};
        if (!addSlots || Number(addSlots) < 1) {
            return res.status(400).json({ error: 'addSlots must be >= 1' });
        }
        const report = await queueX.expandAndDispatch(req.params.courseId, Number(addSlots), {
            batchSizeOverride,
        });
        res.json(report);
    } catch (err) {
        logger.error('Error in /api/admin/courses/:courseId/expand-and-dispatch:', err.message);
        res.status(500).json({ error: err.message });
    }
});

app.get('/api/admin/queue-x/overview', async (req, res) => {
    try {
        const [liveSnapshot, overview] = await Promise.all([
            buildLiveSnapshot(null, null),
            fallback.getStatus() ? queueX.getQueueXOverview() : Promise.resolve({ queues: {}, recentDispatches: [] }),
        ]);
        res.json({
            systemPhase: liveSnapshot.systemPhase,
            gatewayBatchSize: admission ? admission.getBatchSize() : config.BATCH_SIZE,
            coursesLive: liveSnapshot.coursesLive,
            queues: overview.queues,
            recentDispatches: overview.recentDispatches,
            fetchedAt: liveSnapshot.fetchedAt,
        });
    } catch (err) {
        logger.error('Error in /api/admin/queue-x/overview:', err.message);
        res.status(500).json({ error: err.message });
    }
});

// 0.8. Study Advisor Proxy -> Capacity Advisor (:3004)
app.use('/api/study-advisor', async (req, res) => {
    try {
        const targetUrl = `${config.CAPACITY_ADVISOR_URL}/api/study-advisor${req.url}`;
        const headers = { 'Content-Type': 'application/json' };
        if (req.headers['x-student-id']) headers['x-student-id'] = req.headers['x-student-id'];
        if (req.headers['x-student-name']) headers['x-student-name'] = req.headers['x-student-name'];

        const fetchOptions = {
            method: req.method,
            headers,
            signal: AbortSignal.timeout(6000),
        };
        if (req.method !== 'GET' && req.method !== 'HEAD' && req.body) {
            fetchOptions.body = JSON.stringify(req.body);
        }

        const response = await fetch(targetUrl, fetchOptions);
        const data = await response.json();
        res.status(response.status).json(data);
    } catch (err) {
        logger.error('Error proxying study-advisor to capacity-advisor:', err.message);
        res.status(502).json({ error: 'Study advisor service temporarily unavailable' });
    }
});

// 1. Join Queue — Enqueue student for a course
app.post('/api/queue/join', fallback.requireRedis, async (req, res) => {
    if (!queue) {
        return res.status(503).json({ error: 'Queue service module not ready yet' });
    }

    try {
        const { studentId, courseId } = req.body;
        if (!studentId || !courseId) {
            return res.status(400).json({ error: 'studentId and courseId are required' });
        }

        // [COURSE FULL CHECK] — Check Redis cache first, then source-of-truth (Mock Backend)
        let courseFull = await redis.get(`course:${courseId}:full`);
        let resolvedSubjectCode = String(courseId).split('_')[0];
        if (!courseFull) {
            try {
                const courseRes = await fetch(`${config.MOCK_BACKEND_URL}/api/courses`);
                const allCourses = await courseRes.json();
                const thisCourse = allCourses.find(c => c.courseId === courseId);
                if (thisCourse && thisCourse.subjectCode) {
                    resolvedSubjectCode = thisCourse.subjectCode;
                }
                if (thisCourse && thisCourse.enrolled >= thisCourse.maxSlots) {
                    courseFull = '1';
                    await redis.set(`course:${courseId}:full`, '1', 'EX', 7200);
                    if (queue) await queue.clearQueue(courseId);
                    logger.info(`📛 [JOIN] Course ${courseId} is FULL (${thisCourse.enrolled}/${thisCourse.maxSlots}). Cached in Redis.`);
                }
            } catch (e) {
                logger.warn(`[JOIN] Could not verify course capacity for ${courseId}: ${e.message}`);
            }
        }

        if (courseFull) {
            return res.status(409).json({
                status: 'course_full',
                code: 'course_full_overflow_available',
                overflowQueueAvailable: true,
                courseId,
                subjectCode: resolvedSubjectCode,
                message: 'Môn học đã đủ sĩ số. Vui lòng chọn nhóm khác còn trống slot hoặc tham gia Hàng đợi Linh động X.',
            });
        }

        const ticketId = uuidv4();
        const batchSize = admission ? admission.getBatchSize() : config.BATCH_SIZE;
        const result = await queue.enqueue(ticketId, courseId, { studentId }, batchSize);
        const resolvedTicketId = (result && result.ticketId) ? result.ticketId : ticketId;

        if (result && result.directAdmission) {
            return res.status(result.idempotent ? 200 : 201).json({
                ticketId: resolvedTicketId,
                studentId,
                courseId,
                directAdmission: true,
                idempotent: Boolean(result.idempotent),
                status: config.TOKEN_STATUS.ACTIVE,
                message: 'Capacity available. Direct ACTIVE token granted.',
            });
        }

        const position = result?.position ?? (await queue.getPosition(resolvedTicketId, courseId));
        const totalInQueue = result?.totalInQueue ?? (await queue.getQueueLength(courseId));

        const wavesNeeded = Math.ceil(position / batchSize);
        const estimatedWaitSeconds = wavesNeeded * config.ACTIVE_TTL;

        res.status(result?.idempotent ? 200 : 201).json({
            ticketId: resolvedTicketId,
            studentId,
            courseId,
            position,
            totalInQueue,
            estimatedWaitSeconds,
            idempotent: Boolean(result?.idempotent),
            status: 'waiting',
            message: `You are #${position} in line for ${courseId}. Estimated wait: ~${estimatedWaitSeconds}s`,
        });
    } catch (err) {
        logger.error('Error in /api/queue/join:', err.message);
        res.status(500).json({ error: err.message });
    }
});

// 2. Check Queue / Token Status
app.get('/api/queue/status/:ticketId', fallback.requireRedis, async (req, res) => {
    if (!queue || !token) {
        return res.status(503).json({ error: 'Queue/Token service module not ready yet' });
    }

    try {
        const { ticketId } = req.params;
        const courseId = req.query.courseId;

        // [COURSE FULL CHECK] — Check if course is already full
        if (courseId) {
            const isFull = await redis.get(`course:${courseId}:full`);
            if (isFull) {
                return res.json({
                    ticketId,
                    courseId,
                    status: 'course_full',
                    message: 'Môn học đã đủ sĩ số. Vui lòng chọn nhóm khác còn trống slot hoặc chờ kỳ sau đăng ký.',
                });
            }
        }

        // Check token first (if already admitted)
        const tokenData = token.verifyToken ? await token.verifyToken(ticketId) : await token.verify(ticketId);
        if (tokenData) {
            return res.json({
                ticketId,
                status: tokenData.status, // PENDING_ENTRY or ACTIVE
                courseId: tokenData.courseId,
                message: tokenData.status === config.TOKEN_STATUS.PENDING_ENTRY
                    ? 'You have been admitted! Click "Enter Session" to start.'
                    : 'Your session is active. You can register.',
            });
        }

        // If not in token store, check queue position
        if (courseId) {
            const position = await queue.getPosition(ticketId, courseId);
            if (position !== null) {
                const totalInQueue = await queue.getQueueLength(courseId);
                const batchSize = admission ? admission.getBatchSize() : config.BATCH_SIZE;
                const wavesNeeded = Math.ceil(position / batchSize);
                const estimatedWaitSeconds = wavesNeeded * config.ACTIVE_TTL;

                return res.json({
                    ticketId,
                    courseId,
                    status: 'waiting',
                    position,
                    totalInQueue,
                    estimatedWaitSeconds,
                });
            }
        }

        // Neither in active/pending token nor in queue → expired or invalid
        res.status(404).json({
            ticketId,
            status: 'expired',
            error: 'Ticket not found or expired',
        });
    } catch (err) {
        logger.error('Error in /api/queue/status:', err.message);
        res.status(500).json({ error: err.message });
    }
});

// 3. Enter Session — Transition from PENDING_ENTRY → ACTIVE
app.post('/api/session/enter', fallback.requireRedis, async (req, res) => {
    if (!admission) {
        return res.status(503).json({ error: 'Admission module not ready yet' });
    }

    try {
        const { ticketId } = req.body;
        if (!ticketId) {
            return res.status(400).json({ error: 'ticketId is required' });
        }

        const result = await admission.enterSession(ticketId);
        if (!result) {
            return res.status(403).json({
                error: 'Cannot enter session: Token expired or not in PENDING_ENTRY status',
            });
        }

        res.json({
            success: true,
            ticketId,
            status: config.TOKEN_STATUS.ACTIVE,
            ttl: config.ACTIVE_TTL,
            message: 'Session activated! You have 3 minutes to complete registration.',
        });
    } catch (err) {
        logger.error('Error in /api/session/enter:', err.message);
        res.status(500).json({ error: err.message });
    }
});

// 4. Session Heartbeat — Keep active session alive
app.post('/api/session/heartbeat', fallback.requireRedis, async (req, res) => {
    if (!admission) {
        return res.status(503).json({ error: 'Admission module not ready yet' });
    }

    try {
        const { ticketId } = req.body;
        if (!ticketId) {
            return res.status(400).json({ error: 'ticketId is required' });
        }

        const result = await admission.heartbeat(ticketId);
        if (!result.ok) {
            return res.status(403).json(result);
        }

        res.json({ ok: true, ticketId, extendedTTL: config.ACTIVE_TTL });
    } catch (err) {
        logger.error('Error in /api/session/heartbeat:', err.message);
        res.status(500).json({ error: err.message });
    }
});

// 5. Course Registration — Final Registration Endpoint
app.post('/api/register', async (req, res) => {
    try {
        const { studentId, courseId, ticketId } = req.body;
        if (!studentId || !courseId) {
            return res.status(400).json({ error: 'studentId and courseId are required' });
        }

        // Fallback mode check: If Redis is down, pass through directly
        if (!fallback.getStatus()) {
            const fallbackResult = await fallback.passThroughRegister(studentId, courseId);
            if (fallbackResult.status >= 200 && fallbackResult.status < 300) {
                await contextEngine.invalidateStaticContext(studentId);
            }
            return res.status(fallbackResult.status).json(fallbackResult.data || { error: fallbackResult.error });
        }

        // Normal mode: Token verification required
        if (!token) {
            return res.status(503).json({ error: 'Token module not ready yet' });
        }

        if (!ticketId) {
            return res.status(400).json({ error: 'ticketId is required for registration' });
        }

        const tokenData = token.verifyToken ? await token.verifyToken(ticketId) : await token.verify(ticketId);
        if (!tokenData || tokenData.status !== config.TOKEN_STATUS.ACTIVE) {
            return res.status(403).json({
                error: 'Access denied: Valid ACTIVE session token required',
            });
        }

        // Forward to Mock Backend
        const result = await proxy.forwardRegistration(studentId, courseId, ticketId);

        if (result.success) {
            const subjectCode = result.data?.subjectCode || courseId.split('_')[0];
            await queueX.autoWithdrawQueueX(studentId, subjectCode);
            if (result.data?.position !== undefined) {
                await recordSlotSample(redis, courseId, result.data.position).catch(() => {});
            }
            // Revoke token upon successful registration
            const revokeFn = token.revokeToken ? token.revokeToken.bind(token) : token.revoke.bind(token);
            await revokeFn(ticketId, courseId);

            // [COURSE FULL CHECK] — After successful registration, check if course is now full
            try {
                const courseRes = await fetch(`${config.MOCK_BACKEND_URL}/api/courses`);
                const allCourses = await courseRes.json();
                const thisCourse = allCourses.find(c => c.courseId === courseId);
                if (thisCourse && thisCourse.enrolled >= thisCourse.maxSlots) {
                    // Mark course as full in Redis (TTL 2 hours)
                    await redis.set(`course:${courseId}:full`, '1', 'EX', 7200);
                    // Clear the entire waiting queue — no point keeping students waiting
                    if (queue) await queue.clearQueue(courseId);
                    logger.info(`📛 Course ${courseId} is now FULL (${thisCourse.enrolled}/${thisCourse.maxSlots}). Queue cleared.`);
                }
            } catch (e) {
                logger.warn(`Could not check course full status for ${courseId}:`, e.message);
            }

            // Trigger admission loop right away so remaining slots get filled fast
            if (admission) {
                admission.admitBatch(courseId).catch(e => logger.error('Error admitting next batch', e));
            }
            return res.status(result.status).json(result.data);
        } else {
            if (result.status === 409 && result.data && result.data.code === 'course_full_overflow_available') {
                return res.status(409).json({
                    ...result.data,
                    overflowQueueAvailable: true,
                });
            }
            return res.status(result.status).json({ error: result.error });
        }
    } catch (err) {
        logger.error('Error in /api/register:', err.message);
        res.status(500).json({ error: err.message });
    }
});

// 6. Direct Pass-Through Register Endpoint (for fallback testing or emergency)
app.post('/api/register/direct', async (req, res) => {
    try {
        const { studentId, courseId } = req.body;
        if (!studentId || !courseId) {
            return res.status(400).json({ error: 'studentId and courseId are required' });
        }
        const result = await fallback.passThroughRegister(studentId, courseId);
        res.status(result.status).json(result.data || { error: result.error });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// 7. Config Update Endpoint (called by Capacity Advisor)
app.put(['/api/config/admission-rate', '/api/queue/config'], (req, res) => {
    try {
        const { rate, batchSize } = req.body;
        const newSize = batchSize || rate;
        if (!newSize || newSize < 1) {
            return res.status(400).json({ error: 'batchSize / rate must be >= 1' });
        }

        if (admission) {
            const oldSize = admission.getBatchSize();
            admission.setBatchSize(newSize);
            return res.json({ oldBatchSize: oldSize, newBatchSize: newSize });
        } else {
            return res.status(503).json({ error: 'Admission module not ready' });
        }
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

async function scanAndDelete(pattern) {
    let cursor = '0';
    let deleted = 0;
    do {
        const [nextCursor, keys] = await redis.scan(cursor, 'MATCH', pattern, 'COUNT', 200);
        cursor = nextCursor;
        if (keys && keys.length > 0) {
            deleted += await redis.del(...keys);
        }
    } while (cursor !== '0');
    return deleted;
}

// Reset Queue Endpoint (for dev/testing cleanup)
app.post('/api/queue/reset', async (req, res) => {
    try {
        const counts = await Promise.all([
            scanAndDelete('edupulse:*'),
            scanAndDelete('advisor:*'),
            scanAndDelete('ticket:*'),
            scanAndDelete('course:*:full'),
        ]);
        const clearedKeys = counts.reduce((sum, n) => sum + n, 0);

        // Trigger unified reset-seed on Mock Backend (Persona + Courses)
        let dbSeeded = false;
        try {
            const seedRes = await fetch(`${config.MOCK_BACKEND_URL}/api/admin/reset-seed`, {
                method: 'POST',
                signal: AbortSignal.timeout(3000),
            });
            dbSeeded = seedRes.ok;
        } catch (e) {
            logger.warn('Failed to call mock backend reset-seed during reset:', e.message);
        }

        logger.info(`🧹 Queue, advisor cache, and seed data reset (${clearedKeys} Redis keys cleared)`);
        res.json({
            message: 'System reset successfully: Redis queues & advisor cache cleared, Mock Backend reset-seed applied.',
            clearedKeys,
            dbSeeded,
        });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// 8. Queue Stats (for Dashboard monitoring)
app.get('/api/queue/stats', async (req, res) => {
    try {
        const batchSize = admission ? admission.getBatchSize() : config.BATCH_SIZE;
        const redisAlive = fallback.getStatus();

        res.json({
            service: 'traffic-gateway',
            redisAlive,
            batchSize,
            admissionIntervalMs: config.ADMISSION_INTERVAL,
            pendingEntryTTL: config.PENDING_ENTRY_TTL,
            activeTTL: config.ACTIVE_TTL,
            timestamp: new Date().toISOString(),
            uptime: process.uptime(),
        });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// 9. Health Check
app.get('/health', (req, res) => {
    res.json({
        status: 'ok',
        service: 'traffic-gateway',
        redisAlive: fallback.getStatus(),
        batchSize: admission ? admission.getBatchSize() : config.BATCH_SIZE,
        uptime: process.uptime(),
        timestamp: new Date().toISOString(),
    });
});

// Server Start
redis.on('connect', () => {
    logger.info('🔴 Connected to Redis');
});

redis.on('error', (err) => {
    logger.error('❌ Redis Connection Error:', err.message);
});

app.listen(config.PORT, () => {
    logger.info(`🚦 Traffic Shaping Gateway running on port ${config.PORT}`);
    logger.info(`   Batch Size: ${config.BATCH_SIZE}, Interval: ${config.ADMISSION_INTERVAL}ms`);
});
