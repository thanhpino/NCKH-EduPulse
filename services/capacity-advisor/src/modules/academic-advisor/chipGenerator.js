/**
 * Dynamic Hint Chip Generator (0 LLM)
 * Generates contextual Quick Reply chips based on primaryPersona, systemPhase, and contextStatus.
 */

function pickTopSubjectCode(staticContext, liveSnapshot) {
    const mustTake = staticContext?.mustTakeCourses || [];
    if (mustTake.length > 0) {
        const sorted = [...mustTake].sort((a, b) => (b.urgencyScore || 0) - (a.urgencyScore || 0));
        return sorted[0].subjectCode;
    }
    const liveCourses = liveSnapshot?.coursesLive || [];
    if (liveCourses.length > 0) {
        return liveCourses[0].subjectCode;
    }
    return 'CS501';
}

/**
 * Generates up to 5 Hint Chips tailored to the student's state.
 *
 * @param {object} bundle
 * @returns {Array<{ intentCode: string, label: string, params?: object }>}
 */
function generateHintChips(bundle) {
    const contextStatus = bundle?.contextStatus || 'READY';
    const staticContext = bundle?.staticContext || null;
    const liveSnapshot = bundle?.liveSnapshot || null;

    const topSubjectCode = pickTopSubjectCode(staticContext, liveSnapshot);
    const systemPhase = liveSnapshot?.systemPhase || 'PRE_REGISTRATION';
    const primaryPersona = staticContext?.primaryPersona || 'STANDARD_PROGRESS';

    const slotChip = {
        intentCode: 'CHECK_SLOT_AND_QUEUE_STATUS',
        label: `Môn ${topSubjectCode} còn chỗ không? Tôi đang ở đâu trong hàng đợi?`,
        params: { subjectCode: topSubjectCode },
    };

    const timetableChip = {
        intentCode: 'BUILD_COMPACT_TIMETABLE',
        label: 'Gợi ý thời khóa biểu gọn, không trùng lịch',
    };

    // Fallback/limited chips when curriculum data is missing or still building
    if (contextStatus === 'PARTIAL' || contextStatus === 'BUILDING' || contextStatus === 'PENDING' || !staticContext) {
        return [slotChip, timetableChip];
    }

    const retakeChip = {
        intentCode: 'ANALYZE_RETAKE_AND_BLOCKERS',
        label: 'Kiểm tra môn nợ & môn tiên quyết bắt buộc kỳ này',
    };

    const roadmapChip = {
        intentCode: 'ANALYZE_ROADMAP',
        label: 'Kiểm tra lộ trình đào tạo và gợi ý môn nên đăng ký',
    };

    const overloadChip = {
        intentCode: 'OVERLOAD_AND_ACCELERATION_CHECK',
        label: 'Môn nào tôi có thể học vượt mà không bị quá tải lộ trình?',
    };

    const graduationChip = {
        intentCode: 'CHECK_GRADUATION_CREDITS',
        label: 'Tôi còn thiếu bao nhiêu tín chỉ để tốt nghiệp?',
    };

    const chips = [];

    if (systemPhase === 'PEAK_OPEN') {
        chips.push(slotChip);
    }

    if (primaryPersona === 'CRITICAL_DELAYED' || primaryPersona === 'GRADUATING_SENIOR') {
        chips.push(retakeChip, timetableChip, graduationChip);
        if (systemPhase !== 'PEAK_OPEN') {
            chips.push(slotChip);
        } else {
            chips.push(roadmapChip);
        }
    } else {
        chips.push(roadmapChip, timetableChip);
        if (systemPhase !== 'PEAK_OPEN') {
            chips.push(overloadChip, slotChip, graduationChip);
        } else {
            chips.push(overloadChip, graduationChip);
        }
    }

    return chips.slice(0, 5);
}

module.exports = {
    generateHintChips,
    pickTopSubjectCode,
};

