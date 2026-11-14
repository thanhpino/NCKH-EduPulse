/**
 * PII Masker & Rehydrator
 * Ensures raw studentId, fullName, email, and phone numbers are stripped before sending data to external LLM APIs.
 */

function escapeRegex(str) {
    return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function maskPiiForLlm(text, { studentId, studentName, pseudonymId = 'STU_SESSION' } = {}) {
    let masked = String(text || '');

    if (studentId) {
        const idPattern = new RegExp(`\\b${escapeRegex(String(studentId).trim())}\\b`, 'g');
        masked = masked.replace(idPattern, pseudonymId);
    }

    if (studentName && String(studentName).trim().length > 1) {
        const namePattern = new RegExp(escapeRegex(String(studentName).trim()), 'gi');
        masked = masked.replace(namePattern, pseudonymId);
    }

    // Mask email addresses and phone-like sequences
    masked = masked.replace(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g, '[EMAIL_MASKED]');
    masked = masked.replace(/\b0\d{8,10}\b/g, '[PHONE_MASKED]');

    return masked;
}

function buildSanitizedStaticSummary(staticContext) {
    if (!staticContext) return null;
    return {
        pseudonymId: staticContext.pseudonymId || 'STU_SESSION',
        primaryPersona: staticContext.primaryPersona,
        personaTags: staticContext.personaTags || [],
        profileMetrics: staticContext.profileMetrics || {},
        creditPolicy: staticContext.creditPolicy || {},
        mustTakeCourses: (staticContext.mustTakeCourses || []).map((c) => ({
            subjectCode: c.subjectCode,
            courseName: c.courseName,
            credits: c.credits,
            urgencyScore: c.urgencyScore,
            urgencyTags: c.urgencyTags,
            studentHistory: c.studentHistory,
            coRequisites: c.coRequisites,
            linkedLabRequired: c.linkedLabRequired,
        })),
        enrolledCourseIds: (staticContext.enrolledCourses || []).map((c) => c.courseId),
    };
}

function rehydrateReply(replyText, { studentName, pseudonymId = 'STU_SESSION' } = {}) {
    const displayName = (studentName && String(studentName).trim()) || 'bạn';
    let text = String(replyText || '');
    if (pseudonymId) {
        const pseudoPattern = new RegExp(escapeRegex(pseudonymId), 'g');
        text = text.replace(pseudoPattern, displayName);
    }
    text = text.replace(/\[STU_SESSION\]/g, displayName);
    return text;
}

module.exports = {
    maskPiiForLlm,
    buildSanitizedStaticSummary,
    rehydrateReply,
};

