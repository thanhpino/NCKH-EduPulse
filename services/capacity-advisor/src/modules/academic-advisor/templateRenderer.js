const crypto = require('crypto');
const { generateHintChips, pickTopSubjectCode } = require('./chipGenerator');

const PERSONA_LABELS = {
    CRITICAL_DELAYED: 'Ưu tiên Thâm niên lâu năm / Trễ tiến độ',
    GRADUATING_SENIOR: 'Sinh viên Năm cuối / Sắp tốt nghiệp',
    EARLY_GRADUATION: 'Diện Học vượt / Tốt nghiệp sớm',
    STANDARD_PROGRESS: 'Tiến độ chuẩn',
};

const URGENCY_TAG_LABELS = {
    RETAKE_MANDATORY: 'Học lại bắt buộc',
    PREREQUISITE_BLOCKER: 'Tiên quyết mở khóa môn sau',
    GRADUATION_GATE: 'Điều kiện xét tốt nghiệp',
    CORE_CURRENT_TERM: 'Bắt buộc đúng kỳ',
    ELECTIVE_FILLER: 'Tự chọn bổ sung tín chỉ',
};

const DAY_LABELS = {
    2: 'Thứ 2',
    3: 'Thứ 3',
    4: 'Thứ 4',
    5: 'Thứ 5',
    6: 'Thứ 6',
    7: 'Thứ 7',
    8: 'Chủ nhật',
};

function makeAction(actionType, course, label) {
    return {
        actionId: `act_${crypto.randomBytes(4).toString('hex')}`,
        actionType,
        courseId: course.courseId,
        subjectCode: course.subjectCode,
        label,
        generatedAt: new Date().toISOString(),
    };
}

function formatSchedule(schedule) {
    if (!schedule) return 'Chưa có lịch';
    const day = DAY_LABELS[schedule.dayOfWeek] || `Thứ ${schedule.dayOfWeek}`;
    const campus = schedule.campus ? `, ${schedule.campus}` : '';
    const room = schedule.room ? ` (${schedule.room})` : '';
    return `${day}, Tiết ${schedule.startPeriod}-${schedule.endPeriod}${campus}${room}`;
}

/**
 * Renders the initial greeting + persona banner + Hint Chips (0 LLM).
 */
function renderSummary({ studentName, bundle }) {
    const displayName = (studentName && String(studentName).trim()) || 'bạn';
    const contextStatus = bundle?.contextStatus || 'READY';
    const staticContext = bundle?.staticContext;
    const chips = generateHintChips(bundle);

    if (contextStatus === 'BUILDING' || contextStatus === 'PENDING') {
        return {
            contextStatus,
            greeting: `Xin chào ${displayName}! Mình là EduPulseBot. Hệ thống đang đồng bộ lộ trình đào tạo của bạn...`,
            personaBanner: {
                primaryPersona: 'STANDARD_PROGRESS',
                label: 'Đang đồng bộ ngữ cảnh học vụ',
                summary: 'Bạn vẫn có thể tra cứu sĩ số & hàng đợi ngay lúc này.',
            },
            chips,
        };
    }

    if (!staticContext || contextStatus === 'FAILED') {
        return {
            contextStatus: contextStatus === 'FAILED' ? 'FAILED' : 'PARTIAL',
            greeting: `Xin chào ${displayName}! Mình là chatbot EduPulse. Hôm nay mình có thể giúp gì cho bạn?`,
            personaBanner: {
                primaryPersona: 'STANDARD_PROGRESS',
                label: 'Chế độ hỗ trợ cơ bản',
                summary: 'Tạm chưa tải được hồ sơ lộ trình — hỗ trợ tra cứu slot & hàng đợi.',
            },
            chips,
        };
    }

    const metrics = staticContext.profileMetrics || {};
    const primaryPersona = staticContext.primaryPersona || 'STANDARD_PROGRESS';
    const summaryText =
        contextStatus === 'PARTIAL'
            ? 'Đang thiếu dữ liệu lộ trình lịch sử — hỗ trợ tra cứu slot & kiểm tra trùng lịch.'
            : `${metrics.accumulatedCredits ?? 0}/${metrics.requiredCreditsToGraduate ?? 130} tín chỉ • Còn ${metrics.remainingMaxYears ?? '?'} năm hạn đào tạo tối đa`;

    return {
        contextStatus,
        greeting: `Xin chào ${displayName}! Mình là EduPulseBot. Hôm nay mình có thể giúp gì cho bạn?`,
        personaBanner: {
            primaryPersona,
            label: PERSONA_LABELS[primaryPersona] || primaryPersona,
            summary: summaryText,
        },
        chips,
    };
}

function handleAnalyzeRetakeAndBlockers(bundle) {
    const { staticContext, contextStatus } = bundle;
    if (contextStatus === 'PARTIAL' || !staticContext) {
        return {
            reply: 'Hiện hệ thống đang tạm thiếu dữ liệu bảng điểm/lộ trình lịch sử nên chưa thể liệt kê môn nợ. Bạn có thể kiểm tra trực tiếp tình trạng chỗ trống và hàng đợi của các môn đang mở bên dưới.',
            proposedActions: [],
        };
    }

    const mustTake = [...(staticContext.mustTakeCourses || [])].sort(
        (a, b) => (b.urgencyScore || 0) - (a.urgencyScore || 0)
    );

    if (mustTake.length === 0) {
        return {
            reply: 'Theo dữ liệu hiện tại, bạn không có môn nợ hay môn tiên quyết nào cần xử lý gấp trong kỳ này.',
            proposedActions: [],
        };
    }

    const lines = mustTake.map((c, idx) => {
        const reasons = (c.urgencyTags || [])
            .map((t) => URGENCY_TAG_LABELS[t] || t)
            .join(' + ');
        return `${idx + 1}. ${c.subjectCode} - ${c.courseName} (${c.credits} TC, điểm ưu tiên ${c.urgencyScore}): ${reasons}.`;
    });

    return {
        reply: `Các môn ưu tiên hàng đầu bạn cần chú ý trong kỳ này:\n${lines.join('\n')}`,
        proposedActions: [],
    };
}

function handleAnalyzeRoadmap(bundle) {
    const { staticContext, contextStatus } = bundle;
    if (contextStatus === 'PARTIAL' || !staticContext) {
        return {
            reply: 'Hệ thống đang tạm thiếu dữ liệu lộ trình lịch sử nên mình chỉ hỗ trợ kiểm tra trùng lịch trên các môn bạn tự chọn và tra cứu hàng đợi theo thời gian thực.',
            proposedActions: [],
        };
    }

    const m = staticContext.profileMetrics || {};
    const policy = staticContext.creditPolicy || {};
    const mustTake = [...(staticContext.mustTakeCourses || [])].sort(
        (a, b) => (b.urgencyScore || 0) - (a.urgencyScore || 0)
    );

    const topList =
        mustTake.length > 0
            ? mustTake
                .slice(0, 4)
                .map((c) => `• ${c.subjectCode} - ${c.courseName} (${c.credits} TC, ưu tiên ${c.urgencyScore})`)
                .join('\n')
            : '• Chưa ghi nhận môn bắt buộc tồn đọng.';

    return {
        reply:
            `Tóm tắt lộ trình của bạn (${PERSONA_LABELS[staticContext.primaryPersona] || staticContext.primaryPersona}):\n` +
            `- Đã tích lũy: ${m.accumulatedCredits}/${m.requiredCreditsToGraduate} tín chỉ (còn thiếu ${m.remainingCreditsToGraduate} tín chỉ).\n` +
            `- Thời gian đào tạo còn lại: ${m.remainingMaxYears} năm.\n` +
            `- Định mức đăng ký kỳ này: ${policy.minCredits}-${policy.maxCredits} tín chỉ (đã đăng ký ${policy.currentEnrolledCredits} TC).\n` +
            `Đề xuất ưu tiên:\n${topList}`,
        proposedActions: [],
    };
}

function handleOverloadAndAcceleration(bundle) {
    const { staticContext, liveSnapshot, contextStatus } = bundle;
    if (contextStatus === 'PARTIAL' || !staticContext) {
        return {
            reply: 'Cần dữ liệu lộ trình học vụ đầy đủ để đánh giá môn học vượt an toàn. Hiện hệ thống đang ở trạng thái thiếu dữ liệu lịch sử.',
            proposedActions: [],
        };
    }

    const persona = staticContext.primaryPersona;
    const policy = staticContext.creditPolicy || {};
    const headroomCredits = Math.max(0, (policy.maxCredits || 18) - (policy.currentEnrolledCredits || 0));

    if (persona === 'CRITICAL_DELAYED') {
        return {
            reply: `Bạn đang thuộc nhóm ưu tiên xử lý tiến độ (${policy.currentEnrolledCredits}/${policy.maxCredits} TC). Giai đoạn này nên tập trung hoàn thành các môn nợ và môn tiên quyết cốt lõi trước khi cân nhắc học vượt để tránh quá tải.`,
            proposedActions: [],
        };
    }

    const candidates = (liveSnapshot?.coursesLive || []).filter(
        (c) =>
            !c.conflictReport?.hasConflict &&
            c.enrolled < c.maxSlots &&
            (c.credits || 3) <= headroomCredits
    );

    if (candidates.length === 0) {
        return {
            reply: `Bạn còn dư ${headroomCredits} tín chỉ trong hạn mức kỳ này (${policy.maxCredits} TC), nhưng hiện chưa tìm thấy lớp mở phù hợp không trùng lịch và còn chỗ.`,
            proposedActions: [],
        };
    }

    const sorted = [...candidates].sort((a, b) => (b.loadBalancedWeight || 0) - (a.loadBalancedWeight || 0));
    const top = sorted.slice(0, 2);
    const lines = top.map(
        (c) => `• ${c.courseId} (${c.courseName || c.subjectCode}, ${c.credits || 3} TC) — còn ${c.maxSlots - c.enrolled}/${c.maxSlots} chỗ, ${formatSchedule(c.schedule)}.`
    );

    const proposedActions = top.map((c) =>
        makeAction('JOIN_FIFO_QUEUE', c, `Đăng ký / Vào hàng đợi (${c.courseId})`)
    );

    return {
        reply: `Bạn còn dư ${headroomCredits} tín chỉ trong trần tối đa (${policy.maxCredits} TC). Các lớp khả dụng không trùng lịch hiện tại:\n${lines.join('\n')}`,
        proposedActions,
    };
}

function handleBuildCompactTimetable(bundle) {
    const { liveSnapshot } = bundle;
    const coursesLive = liveSnapshot?.coursesLive || [];

    const validOpen = coursesLive
        .filter((c) => !c.conflictReport?.hasConflict && c.enrolled < c.maxSlots)
        .sort((a, b) => (b.loadBalancedWeight || 0) - (a.loadBalancedWeight || 0));

    const conflicted = coursesLive.filter((c) => c.conflictReport?.hasConflict);

    if (validOpen.length === 0) {
        const conflictNotes = conflicted
            .slice(0, 3)
            .map((c) => {
                const reason = c.conflictReport?.conflicts?.[0]?.reason || 'Xung đột lịch/tín chỉ';
                return `• ${c.courseId}: ${reason}`;
            })
            .join('\n');

        return {
            reply:
                'Hiện tại không có nhóm lớp còn chỗ nào hoàn toàn sạch xung đột với lịch hiện hữu của bạn.' +
                (conflictNotes ? `\nChi tiết xung đột đã phát hiện:\n${conflictNotes}` : ''),
            proposedActions: [],
        };
    }

    // Pick at most one best load-balanced group per subjectCode
    const chosenBySubject = [];
    const seenSubjects = new Set();
    for (const c of validOpen) {
        if (!seenSubjects.has(c.subjectCode)) {
            seenSubjects.add(c.subjectCode);
            chosenBySubject.push(c);
        }
    }

    const lines = chosenBySubject.map(
        (c) =>
            `• ${c.courseId} (${c.courseName || c.subjectCode}): ${formatSchedule(c.schedule)} — còn ${c.maxSlots - c.enrolled}/${c.maxSlots} chỗ.`
    );

    const proposedActions = chosenBySubject.slice(0, 3).map((c) =>
        makeAction('JOIN_FIFO_QUEUE', c, `Vào hàng đợi FIFO (${c.courseId})`)
    );

    return {
        reply:
            `Phương án các nhóm lớp không trùng lịch (đã kiểm tra Thứ × Tiết × Tuần học × Cơ sở × Ca thi × Tín chỉ và phân bổ cân tải):\n` +
            `${lines.join('\n')}`,
        proposedActions,
    };
}

function handleCheckSlotAndQueueStatus(bundle, params = {}) {
    const { staticContext, liveSnapshot } = bundle;
    const targetSubject = params.subjectCode || pickTopSubjectCode(staticContext, liveSnapshot);
    const matchingGroups = (liveSnapshot?.coursesLive || []).filter(
        (c) => c.subjectCode === targetSubject
    );

    if (matchingGroups.length === 0) {
        return {
            reply: `Hiện chưa có dữ liệu thời gian thực cho các nhóm lớp của môn ${targetSubject}.`,
            proposedActions: [],
        };
    }

    const proposedActions = [];
    const lines = matchingGroups.map((g) => {
        if (g.queueMode === 'PHASE_2_OVERFLOW_QUEUE_X' || g.enrolled >= g.maxSlots) {
            const rankPart =
                g.estimatedQueueXRank != null
                    ? `Ước tính tại thời điểm hiện tại, bạn sẽ xếp khoảng #${g.estimatedQueueXRank}/${Math.max(g.estimatedQueueXTotal || 1, g.estimatedQueueXRank)} trong Hàng đợi Ưu Tiên nếu tham gia (thứ hạng có thể thay đổi và hệ thống sẽ kiểm tra lại trùng lịch khi có lớp mở thêm slot).`
                    : `Lớp đã chuyển sang Hàng đợi Ưu Tiên (hiện có khoảng ${g.estimatedQueueXTotal || 0} sinh viên đang chờ).`;

            if (!g.conflictReport?.hasConflict) {
                proposedActions.push(
                    makeAction('JOIN_OVERFLOW_QUEUE_X', g, `Vào Hàng đợi Ưu Tiên (${g.courseId})`)
                );
            }
            return `• ${g.courseId} (Nhóm ${g.groupCode}): Đã đầy ${g.enrolled}/${g.maxSlots}. ${rankPart}`;
        }

        const remaining = g.maxSlots - g.enrolled;
        let forecastText = '';
        if (g.forecast?.enabled && Array.isArray(g.forecast.estimatedSecondsToFullRange)) {
            const [minSec, maxSec] = g.forecast.estimatedSecondsToFullRange;
            forecastText = ` Tốc độ đăng ký ước tính có thể đầy sau khoảng ${minSec}-${maxSec} giây.`;
        }
        const conflictNote = g.conflictReport?.hasConflict
            ? ` ⚠️ Lưu ý: ${g.conflictReport.conflicts?.[0]?.reason || 'Có xung đột lịch'}.`
            : '';

        if (!g.conflictReport?.hasConflict) {
            proposedActions.push(
                makeAction('JOIN_FIFO_QUEUE', g, `Đăng ký / Vào hàng đợi FIFO (${g.courseId})`)
            );
        }

        return `• ${g.courseId} (Nhóm ${g.groupCode}): Còn ${remaining}/${g.maxSlots} chỗ (Hàng đợi FIFO: ${g.fifoLength} người).${forecastText}${conflictNote}`;
    });

    return {
        reply: `Tình trạng thời gian thực môn ${targetSubject}:\n${lines.join('\n')}`,
        proposedActions,
    };
}

function handleCheckGraduationCredits(bundle) {
    const { staticContext, contextStatus } = bundle;
    if (contextStatus === 'PARTIAL' || !staticContext) {
        return {
            reply: 'Hệ thống đang tạm thiếu dữ liệu bảng điểm tích lũy nên chưa thể tính chính xác số tín chỉ còn thiếu để xét tốt nghiệp.',
            proposedActions: [],
        };
    }

    const m = staticContext.profileMetrics || {};
    const gateCourses = (staticContext.mustTakeCourses || []).filter((c) =>
        (c.urgencyTags || []).includes('GRADUATION_GATE')
    );

    const gateText =
        gateCourses.length > 0
            ? `\nCác môn chốt chặn tốt nghiệp chưa hoàn thành:\n${gateCourses
                .map((c) => `• ${c.subjectCode} - ${c.courseName} (${c.credits} TC)`)
                .join('\n')}`
            : '';

    return {
        reply:
            `Tiến độ tín chỉ tốt nghiệp của bạn:\n` +
            `- Đã tích lũy: ${m.accumulatedCredits}/${m.requiredCreditsToGraduate} tín chỉ.\n` +
            `- Còn thiếu: ${m.remainingCreditsToGraduate} tín chỉ.\n` +
            `- Hạn đào tạo tối đa còn lại: ${m.remainingMaxYears} năm (quy chế tối đa ${m.maxTrainingYears} năm).` +
            gateText,
        proposedActions: [],
    };
}

/**
 * Deterministically executes an IntentCode without calling any LLM.
 */
function renderIntentReply({ intentCode, params = {}, bundle }) {
    let result;
    switch (intentCode) {
        case 'ANALYZE_RETAKE_AND_BLOCKERS':
            result = handleAnalyzeRetakeAndBlockers(bundle);
            break;
        case 'ANALYZE_ROADMAP':
            result = handleAnalyzeRoadmap(bundle);
            break;
        case 'OVERLOAD_AND_ACCELERATION_CHECK':
            result = handleOverloadAndAcceleration(bundle);
            break;
        case 'BUILD_COMPACT_TIMETABLE':
            result = handleBuildCompactTimetable(bundle);
            break;
        case 'CHECK_SLOT_AND_QUEUE_STATUS':
            result = handleCheckSlotAndQueueStatus(bundle, params);
            break;
        case 'CHECK_GRADUATION_CREDITS':
            result = handleCheckGraduationCredits(bundle);
            break;
        default:
            return null;
    }

    return {
        intentCode,
        reply: result.reply,
        source: 'DETERMINISTIC_TEMPLATE',
        chips: generateHintChips(bundle),
        proposedActions: result.proposedActions || [],
    };
}

module.exports = {
    PERSONA_LABELS,
    renderSummary,
    renderIntentReply,
};
