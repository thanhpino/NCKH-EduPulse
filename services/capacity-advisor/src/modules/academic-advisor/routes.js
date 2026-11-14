const express = require('express');
const contextAdapter = require('./contextAdapter');
const chipGenerator = require('./chipGenerator');
const templateRenderer = require('./templateRenderer');
const { createGuardrails } = require('./guardrails');
const intentRouter = require('./intentRouter');
const { createGroqAdvisorClient } = require('./groqClient');

const VALID_INTENT_CODES = new Set([
    'ANALYZE_RETAKE_AND_BLOCKERS',
    'ANALYZE_ROADMAP',
    'OVERLOAD_AND_ACCELERATION_CHECK',
    'BUILD_COMPACT_TIMETABLE',
    'CHECK_SLOT_AND_QUEUE_STATUS',
    'CHECK_GRADUATION_CREDITS',
]);

function inferIntentCodeFromMessage(message) {
    const norm = intentRouter.normalizeText(message);
    if (/\b(slot|cho trong|con cho|hang doi|xep hang|batch|thu may|vi tri)\b/.test(norm)) {
        const codeMatch = String(message).match(/\b([A-Za-z]{2,4}\d{3,4})\b/);
        return {
            intentCode: 'CHECK_SLOT_AND_QUEUE_STATUS',
            params: codeMatch ? { subjectCode: codeMatch[1].toUpperCase() } : {},
        };
    }
    if (/\b(trung lich|thoi khoa bieu|lich hoc|gom buoi|tkb)\b/.test(norm)) {
        return { intentCode: 'BUILD_COMPACT_TIMETABLE', params: {} };
    }
    if (/\b(mon no|hoc lai|tien quyet|bat buoc|chot chan)\b/.test(norm)) {
        return { intentCode: 'ANALYZE_RETAKE_AND_BLOCKERS', params: {} };
    }
    if (/\b(hoc vuot|qua tai|toi da)\b/.test(norm)) {
        return { intentCode: 'OVERLOAD_AND_ACCELERATION_CHECK', params: {} };
    }
    if (/\b(tot nghiep|bao nhieu tin chi|thieu bao nhieu)\b/.test(norm)) {
        return { intentCode: 'CHECK_GRADUATION_CREDITS', params: {} };
    }
    return { intentCode: 'ANALYZE_ROADMAP', params: {} };
}

function createStudyAdvisorRouter(options = {}) {
    const router = express.Router();
    const guardrails = options.guardrails || createGuardrails();
    const groqClient = options.groqClient || createGroqAdvisorClient(options.groqOptions);

    // GET /api/study-advisor/status (Circuit Breaker & Active Model Status)
    router.get('/status', (req, res) => {
        res.json({
            status: 'ok',
            circuit: groqClient.getCircuitStatus(),
        });
    });

    // GET /api/study-advisor/summary (0 LLM)
    router.get('/summary', async (req, res) => {
        try {
            const studentId = String(req.headers['x-student-id'] || req.query.studentId || '52000001').trim();
            const studentName = String(req.headers['x-student-name'] || req.query.studentName || 'Sinh viên').trim();
            const fixtureFile = req.query.fixture ? String(req.query.fixture).trim() : null;

            const bundle = await contextAdapter.getAdvisorBundle(studentId, { fixtureFile });
            const summary = templateRenderer.renderSummary({ studentName, bundle });
            res.json(summary);
        } catch (err) {
            console.error(' [STUDY-ADVISOR] /summary error:', err.message);
            res.status(500).json({ error: 'Failed to generate study advisor summary', details: err.message });
        }
    });

    // POST /api/study-advisor/intent (0 LLM - Deterministic Hint Chip execution)
    router.post('/intent', async (req, res) => {
        try {
            const { intentCode, params = {}, fixture } = req.body || {};
            if (!intentCode || !VALID_INTENT_CODES.has(intentCode)) {
                return res.status(400).json({
                    error: 'Invalid or missing intentCode',
                    allowedIntents: Array.from(VALID_INTENT_CODES),
                });
            }

            const studentId = String(
                req.headers['x-student-id'] || req.body?.studentId || '52000001'
            ).trim();
            const fixtureFile = fixture ? String(fixture).trim() : null;

            // Clicking a valid Hint Chip resets off-topic streak
            guardrails.resetStreak(studentId);

            const bundle = await contextAdapter.getAdvisorBundle(studentId, { fixtureFile });
            const response = templateRenderer.renderIntentReply({ intentCode, params, bundle });
            res.json(response);
        } catch (err) {
            console.error(' [STUDY-ADVISOR] /intent error:', err.message);
            res.status(500).json({ error: 'Failed to execute study advisor intent', details: err.message });
        }
    });

    // POST /api/study-advisor/chat (Free-form input with Guardrails & 7-Category Intent Router)
    router.post('/chat', async (req, res) => {
        try {
            const { message, fixture } = req.body || {};
            const studentId = String(
                req.headers['x-student-id'] || req.body?.studentId || '52000001'
            ).trim();
            const fixtureFile = fixture ? String(fixture).trim() : null;

            // 1. Validate message length (<= 400 chars)
            const validation = guardrails.validateMessageInput(message);
            if (!validation.valid) {
                return res.status(validation.status).json({ error: validation.error });
            }

            const bundle = await contextAdapter.getAdvisorBundle(studentId, { fixtureFile });
            const chips = chipGenerator.generateHintChips(bundle);

            // 2. Check off-topic temporary lock (60s after 3 consecutive off-topic/injection hits)
            const lockStatus = guardrails.getLockStatus(studentId);
            if (lockStatus.locked) {
                return res.json({
                    intentCategory: 'OFF_TOPIC',
                    reply: `Ô nhập tự do đang tạm khóa ${lockStatus.inputLockedSeconds} giây do hỏi lệch chủ đề liên tiếp. Vui lòng chọn các gợi ý nhanh bên dưới nhé:`,
                    isFallback: false,
                    inputLockedSeconds: lockStatus.inputLockedSeconds,
                    chips,
                    proposedActions: [],
                });
            }

            // 3. Per-student sliding-window rate limit
            const rateStatus = guardrails.checkRateLimit(studentId);
            if (!rateStatus.allowed) {
                return res.status(429).json({
                    error: `Bạn gửi tin nhắn quá nhanh. Vui lòng thử lại sau ${rateStatus.retryAfterSeconds} giây hoặc dùng các gợi ý nhanh.`,
                    retryAfterSeconds: rateStatus.retryAfterSeconds,
                    chips,
                });
            }

            // 4. 7-Category Intent Classification
            const classification = intentRouter.classifyIntent(validation.message, {
                sessionStudentId: studentId,
            });

            if (classification.intentCategory === 'SECURITY_INJECTION_OR_PRIVACY') {
                guardrails.logSecurityEvent({
                    studentId,
                    reason: classification.reason,
                    messageSnippet: validation.message,
                });
                const streakRes = guardrails.recordOffTopicHit(studentId);
                return res.json(
                    intentRouter.getPrebuiltCategoryResponse('SECURITY_INJECTION_OR_PRIVACY', {
                        chips,
                        inputLockedSeconds: streakRes.inputLockedSeconds,
                    })
                );
            }

            if (classification.intentCategory === 'OFF_TOPIC') {
                const streakRes = guardrails.recordOffTopicHit(studentId);
                return res.json(
                    intentRouter.getPrebuiltCategoryResponse('OFF_TOPIC', {
                        chips,
                        inputLockedSeconds: streakRes.inputLockedSeconds,
                    })
                );
            }

            if (classification.intentCategory !== 'IN_SCOPE_ACADEMIC') {
                return res.json(
                    intentRouter.getPrebuiltCategoryResponse(classification.intentCategory, { chips })
                );
            }

            // Valid IN_SCOPE_ACADEMIC message resets off-topic streak
            guardrails.resetStreak(studentId);

            const studentName = String(
                req.headers['x-student-name'] || req.body?.studentName || 'bạn'
            ).trim();

            if (typeof options.inScopeHandler === 'function') {
                const aiResult = await options.inScopeHandler({
                    studentId,
                    studentName,
                    message: validation.message,
                    bundle,
                    chips,
                });
                return res.json(aiResult);
            }

            const aiResult = await groqClient.handleInScopeChat({
                studentId,
                studentName,
                message: validation.message,
                bundle,
                chips,
            });
            return res.json(aiResult);
        } catch (err) {
            console.error(' [STUDY-ADVISOR] /chat error:', err.message);
            res.status(500).json({ error: 'Failed to process chat message', details: err.message });
        }
    });

    return router;
}

module.exports = {
    VALID_INTENT_CODES,
    createStudyAdvisorRouter,
};
