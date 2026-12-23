const crypto = require('crypto');

const ALLOWED_ACTION_TYPES = new Set([
    'DIRECT_REGISTER',
    'JOIN_FIFO_QUEUE',
    'JOIN_OVERFLOW_QUEUE_X',
    'UNREGISTER',
]);

const MAX_PROPOSED_ACTIONS = 4;

/**
 * Validates and sanitizes LLM-proposed actions against real course inventory and conflict status.
 */
function validateProposedActions(rawActions, bundle) {
    if (!Array.isArray(rawActions)) return [];

    const liveCourses = bundle?.liveSnapshot?.coursesLive || [];
    const enrolledCourses = bundle?.staticContext?.enrolledCourses || [];

    const liveById = new Map(liveCourses.map((c) => [c.courseId, c]));
    const enrolledById = new Map(enrolledCourses.map((c) => [c.courseId, c]));

    const validated = [];
    const seenKeys = new Set();

    for (const item of rawActions) {
        if (!item || typeof item !== 'object') continue;
        const actionType = String(item.actionType || '').trim();
        const courseId = String(item.courseId || '').trim();

        if (!ALLOWED_ACTION_TYPES.has(actionType) || !courseId) continue;

        const dedupKey = `${actionType}:${courseId}`;
        if (seenKeys.has(dedupKey)) continue;

        if (actionType === 'UNREGISTER') {
            const enrolled = enrolledById.get(courseId);
            if (!enrolled) continue;
            seenKeys.add(dedupKey);
            validated.push({
                actionId: `act_${crypto.randomBytes(4).toString('hex')}`,
                actionType,
                courseId,
                subjectCode: enrolled.subjectCode,
                label: String(item.label || `Hủy đăng ký (${courseId})`).slice(0, 80),
                generatedAt: new Date().toISOString(),
            });
            continue;
        }

        const live = liveById.get(courseId);
        if (!live) continue; // Strip hallucinated courseIds
        if (live.conflictReport?.hasConflict) continue; // Never propose conflicting registration

        seenKeys.add(dedupKey);
        validated.push({
            actionId: `act_${crypto.randomBytes(4).toString('hex')}`,
            actionType,
            courseId,
            subjectCode: live.subjectCode,
            label: String(item.label || `Thực hiện ${actionType} (${courseId})`).slice(0, 80),
            generatedAt: new Date().toISOString(),
        });

        if (validated.length >= MAX_PROPOSED_ACTIONS) break;
    }

    return validated;
}

module.exports = {
    ALLOWED_ACTION_TYPES,
    validateProposedActions,
};

