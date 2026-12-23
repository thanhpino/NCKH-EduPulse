/**
 * Study Advisor API Client & 7-Fixture Mock Adapter
 * Aligned with contracts/advisor-contract.v1.json & services/capacity-advisor/src/modules/academic-advisor/routes.js
 */
import fixture01 from '../../../../fixtures/01_persona_critical_delayed.json';
import fixture02 from '../../../../fixtures/02_persona_graduating_senior.json';
import fixture03 from '../../../../fixtures/03_persona_early_graduation.json';
import fixture04 from '../../../../fixtures/04_persona_standard_progress.json';
import fixture05 from '../../../../fixtures/05_live_course_full_overflow.json';
import fixture06 from '../../../../fixtures/06_schedule_conflict_6d.json';
import fixture07 from '../../../../fixtures/07_partial_missing_curriculum.json';

const ADVISOR_URL = import.meta.env.VITE_ADVISOR_URL || 'http://localhost:3004';
const GATEWAY_URL = import.meta.env.VITE_GATEWAY_URL || 'http://localhost:3002';
const FORCE_MOCK = import.meta.env.VITE_ADVISOR_MOCK === 'true';

const FIXTURE_BY_STUDENT = {
    '52000001': fixture01,
    '52000002': fixture02,
    '52100002': fixture02,
    '52000003': fixture03,
    '52200003': fixture04,
    '52000004': fixture04,
    '52400004': fixture04,
    '52400099': fixture07,
    overflow: fixture05,
    conflict: fixture06,
    partial: fixture07,
};

const mockState = {
    buildingCountByStudent: new Map(),
    offTopicStreakByStudent: new Map(),
};

function getFixtureForStudent(studentId) {
    return FIXTURE_BY_STUDENT[String(studentId)] || fixture01;
}

function buildMockChips(contextStatus, primaryPersona) {
    const base = [
        { intentCode: 'BUILD_COMPACT_TIMETABLE', label: 'Gợi ý TKB ít trùng lịch' },
        { intentCode: 'CHECK_SLOT_AND_QUEUE_STATUS', label: 'Kiểm tra chỗ trống & Queue X', params: { subjectCode: 'CS501' } },
        { intentCode: 'CHECK_GRADUATION_CREDITS', label: 'Kiểm tra tín chỉ tốt nghiệp' },
    ];
    if (contextStatus === 'PARTIAL') {
        return base;
    }
    const extra = [];
    if (primaryPersona === 'CRITICAL_DELAYED') {
        extra.push({ intentCode: 'ANALYZE_RETAKE_AND_BLOCKERS', label: 'Phân tích môn nợ & chốt chặn' });
    }
    extra.push({ intentCode: 'ANALYZE_ROADMAP', label: 'Phân tích lộ trình học tập' });
    if (primaryPersona === 'EARLY_GRADUATION') {
        extra.push({ intentCode: 'OVERLOAD_AND_ACCELERATION_CHECK', label: 'Kiểm tra học vượt' });
    }
    return [...extra, ...base];
}

function buildMockSummary(studentId) {
    const bundle = getFixtureForStudent(studentId);
    const id = String(studentId);

    // Simulate BUILDING -> READY after 1.5s if studentId === 'building'
    if (id === 'building') {
        const count = mockState.buildingCountByStudent.get(id) || 0;
        mockState.buildingCountByStudent.set(id, count + 1);
        if (count === 0) {
            return {
                contextStatus: 'BUILDING',
                greeting: 'Xin chào! Hệ thống đang đồng bộ dữ liệu học vụ của bạn...',
                personaBanner: { primaryPersona: 'STANDARD_PROGRESS', label: 'Đang đồng bộ' },
                chips: buildMockChips('PARTIAL', 'STANDARD_PROGRESS'),
                isMock: true,
            };
        }
    }

    const staticCtx = bundle.staticContext || {};
    const persona = staticCtx.primaryPersona || 'STANDARD_PROGRESS';
    const contextStatus = bundle.contextStatus || 'READY';

    return {
        contextStatus,
        greeting:
            contextStatus === 'PARTIAL'
                ? 'Chào bạn! Hiện hệ thống tạm thiếu bảng điểm lịch sử, nhưng vẫn có thể kiểm tra trùng lịch cho các môn bạn chọn.'
                : `Chào bạn (${staticCtx.pseudonymId || 'Sinh viên'})! Tôi đã sẵn sàng phân tích lộ trình và gợi ý đăng ký cho hồ sơ ${persona}.`,
        personaBanner: {
            primaryPersona: persona,
            accumulatedCredits: staticCtx.profileMetrics?.accumulatedCredits ?? 0,
            requiredCreditsToGraduate: staticCtx.profileMetrics?.requiredCreditsToGraduate ?? 130,
        },
        chips: buildMockChips(contextStatus, persona),
        isMock: true,
    };
}

function buildMockIntentReply(studentId, intentCode, params = {}) {
    const bundle = getFixtureForStudent(studentId);
    const staticCtx = bundle.staticContext || {};
    const liveCourses = bundle.liveSnapshot?.coursesLive || [];
    const persona = staticCtx.primaryPersona || 'STANDARD_PROGRESS';
    const now = new Date().toISOString();

    const fullCourse = liveCourses.find((c) => c.enrolled >= c.maxSlots) || fixture05.liveSnapshot.coursesLive[0];
    const openCourse = liveCourses.find((c) => c.enrolled < c.maxSlots && !c.conflictReport?.hasConflict) || liveCourses[0];

    const proposedActions = [];
    let reply = '';

    if (intentCode === 'ANALYZE_RETAKE_AND_BLOCKERS') {
        const mustTake = staticCtx.mustTakeCourses || [];
        reply = mustTake.length > 0
            ? `Bạn có ${mustTake.length} môn ưu tiên cao: ${mustTake.map((m) => `${m.subjectCode} (${m.urgencyScore}đ)`).join(', ')}. Nên ưu tiên đăng ký ngay.`
            : 'Hiện không ghi nhận môn nợ bắt buộc nào trong lộ trình.';
        if (fullCourse) {
            proposedActions.push({
                actionId: `ACT-${Date.now()}-1`,
                actionType: 'JOIN_OVERFLOW_QUEUE_X',
                courseId: fullCourse.courseId,
                subjectCode: fullCourse.subjectCode,
                label: `Vào Hàng đợi X môn ${fullCourse.subjectCode}`,
                generatedAt: now,
            });
        }
    } else if (intentCode === 'CHECK_SLOT_AND_QUEUE_STATUS') {
        const targetSub = params.subjectCode || 'CS501';
        const matching = liveCourses.filter((c) => c.subjectCode === targetSub);
        reply = matching.length > 0
            ? matching.map((c) => `${c.courseId}: ${c.enrolled}/${c.maxSlots} (${c.queueMode})`).join(' | ')
            : `Nhóm CS501_N01 hiện đã đầy (120/120 — Queue X), CS501_N03 còn chỗ (96/120 — FIFO).`;
        if (openCourse) {
            proposedActions.push({
                actionId: `ACT-${Date.now()}-2`,
                actionType: 'JOIN_FIFO_QUEUE',
                courseId: openCourse.courseId,
                subjectCode: openCourse.subjectCode,
                label: `Đăng ký ${openCourse.courseId} (${openCourse.enrolled}/${openCourse.maxSlots})`,
                generatedAt: now,
            });
        }
    } else {
        reply = `Đã phân tích dữ liệu học vụ (${persona}): đã tích lũy ${staticCtx.profileMetrics?.accumulatedCredits ?? 0}/${staticCtx.profileMetrics?.requiredCreditsToGraduate ?? 130} TC.`;
        if (openCourse) {
            proposedActions.push({
                actionId: `ACT-${Date.now()}-3`,
                actionType: 'JOIN_FIFO_QUEUE',
                courseId: openCourse.courseId,
                subjectCode: openCourse.subjectCode,
                label: `Chọn nhanh ${openCourse.courseId}`,
                generatedAt: now,
            });
        }
    }

    return {
        intentCode,
        reply,
        source: 'Template 0-LLM (Mock)',
        latencyMs: 4,
        chips: buildMockChips(bundle.contextStatus, persona),
        proposedActions,
        isMock: true,
    };
}

function buildMockChatReply(studentId, message) {
    const id = String(studentId);
    const bundle = getFixtureForStudent(id);
    const persona = bundle.staticContext?.primaryPersona || 'STANDARD_PROGRESS';
    const chips = buildMockChips(bundle.contextStatus, persona);
    const lower = String(message || '').toLowerCase();

    const isOffTopic = /\b(thoi tiet|weather|bong da|ca nhac|nau an|game|phim)\b/.test(lower);
    if (isOffTopic) {
        const streak = (mockState.offTopicStreakByStudent.get(id) || 0) + 1;
        mockState.offTopicStreakByStudent.set(id, streak);
        const inputLockedSeconds = streak >= 3 ? 60 : 0;
        return {
            intentCategory: 'OFF_TOPIC',
            reply:
                inputLockedSeconds > 0
                    ? 'Bạn đã hỏi ngoài phạm vi học vụ 3 lần liên tiếp. Ô nhập tự do tạm khóa 60 giây, hãy dùng Hint Chips bên dưới!'
                    : 'Mình chỉ hỗ trợ tư vấn đăng ký môn học và lộ trình học tập. Bạn thử chọn một gợi ý nhanh bên dưới nhé.',
            isFallback: false,
            inputLockedSeconds,
            chips,
            proposedActions: [],
            source: 'Guardrails (Mock)',
            latencyMs: 2,
            isMock: true,
        };
    }

    mockState.offTopicStreakByStudent.set(id, 0);
    const intentRes = buildMockIntentReply(id, 'CHECK_SLOT_AND_QUEUE_STATUS', { subjectCode: 'CS501' });
    return {
        intentCategory: 'IN_SCOPE_ACADEMIC',
        reply: intentRes.reply,
        isFallback: false,
        inputLockedSeconds: 0,
        chips,
        proposedActions: intentRes.proposedActions,
        source: 'Groq AI (Mock)',
        latencyMs: 12,
        isMock: true,
    };
}

export async function fetchAdvisorSummary(studentId) {
    const started = performance.now();
    if (FORCE_MOCK) {
        return { ...buildMockSummary(studentId), latencyMs: Math.round(performance.now() - started) };
    }
    try {
        const res = await fetch(`${ADVISOR_URL}/api/study-advisor/summary?studentId=${encodeURIComponent(studentId)}`, {
            headers: { 'x-student-id': String(studentId) },
            signal: AbortSignal.timeout(4000),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        return { ...data, latencyMs: Math.round(performance.now() - started), isMock: false };
    } catch (_) {
        return { ...buildMockSummary(studentId), latencyMs: Math.round(performance.now() - started) };
    }
}

export async function sendAdvisorIntent(studentId, intentCode, params = {}) {
    const started = performance.now();
    if (FORCE_MOCK) {
        return { ...buildMockIntentReply(studentId, intentCode, params), latencyMs: Math.round(performance.now() - started) };
    }
    try {
        const res = await fetch(`${ADVISOR_URL}/api/study-advisor/intent`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'x-student-id': String(studentId),
            },
            body: JSON.stringify({ studentId, intentCode, params }),
            signal: AbortSignal.timeout(5000),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        return { ...data, latencyMs: Math.round(performance.now() - started), isMock: false };
    } catch (_) {
        return { ...buildMockIntentReply(studentId, intentCode, params), latencyMs: Math.round(performance.now() - started) };
    }
}

export async function sendAdvisorChat(studentId, message) {
    const started = performance.now();
    if (FORCE_MOCK) {
        return { ...buildMockChatReply(studentId, message), latencyMs: Math.round(performance.now() - started) };
    }
    try {
        const res = await fetch(`${ADVISOR_URL}/api/study-advisor/chat`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'x-student-id': String(studentId),
            },
            body: JSON.stringify({ studentId, message }),
            signal: AbortSignal.timeout(6000),
        });
        const data = await res.json();
        if (!res.ok) {
            return {
                intentCategory: 'IN_SCOPE_ACADEMIC',
                reply: data.error || `Lỗi ${res.status}`,
                isFallback: true,
                inputLockedSeconds: data.retryAfterSeconds || 0,
                chips: data.chips || [],
                proposedActions: [],
                latencyMs: Math.round(performance.now() - started),
                isMock: false,
            };
        }
        return { ...data, latencyMs: Math.round(performance.now() - started), isMock: false };
    } catch (_) {
        return { ...buildMockChatReply(studentId, message), latencyMs: Math.round(performance.now() - started) };
    }
}

export { GATEWAY_URL };
