/**
 * 3 Read-Only Tools for Groq Function Calling
 * All tools are bound to the authenticated session bundle and NEVER accept studentId from the LLM.
 */

const TOOL_DEFINITIONS = [
    {
        type: 'function',
        function: {
            name: 'get_live_course_and_slope',
            description:
                'Lấy sĩ số thời gian thực, hàng đợi FIFO, và dự báo tốc độ lấp đầy (nếu có) của một mã môn học.',
            parameters: {
                type: 'object',
                properties: {
                    subjectCode: {
                        type: 'string',
                        description: 'Mã môn học, ví dụ CS501, SE402, CS1001',
                    },
                },
                required: ['subjectCode'],
            },
        },
    },
    {
        type: 'function',
        function: {
            name: 'get_my_queue_status',
            description:
                'Kiểm tra ước tính vị trí hàng đợi FIFO hoặc Hàng đợi Ưu Tiên của sinh viên hiện tại cho một môn học.',
            parameters: {
                type: 'object',
                properties: {
                    subjectCode: {
                        type: 'string',
                        description: 'Mã môn học cần kiểm tra hàng đợi',
                    },
                },
                required: ['subjectCode'],
            },
        },
    },
    {
        type: 'function',
        function: {
            name: 'simulate_clean_timetable',
            description:
                'Kiểm tra xung đột lịch (Thứ, Tiết, Tuần học, Cơ sở, Ca thi, Trần tín chỉ) và lọc các nhóm lớp không trùng lịch.',
            parameters: {
                type: 'object',
                properties: {
                    candidateSubjectCodes: {
                        type: 'array',
                        items: { type: 'string' },
                        description: 'Danh sách mã môn muốn kiểm tra ghép lịch',
                    },
                },
                required: ['candidateSubjectCodes'],
            },
        },
    },
];

function createToolExecutor({ bundle }) {
    const liveCourses = bundle?.liveSnapshot?.coursesLive || [];

    async function executeTool(toolName, rawArgs = {}) {
        let args = rawArgs;
        if (typeof rawArgs === 'string') {
            try {
                args = JSON.parse(rawArgs);
            } catch {
                args = {};
            }
        }

        if (toolName === 'get_live_course_and_slope') {
            const subjectCode = String(args.subjectCode || '').trim().toUpperCase();
            const groups = liveCourses
                .filter((c) => c.subjectCode === subjectCode)
                .map((c) => ({
                    courseId: c.courseId,
                    groupCode: c.groupCode,
                    enrolled: c.enrolled,
                    maxSlots: c.maxSlots,
                    remainingSlots: Math.max(0, c.maxSlots - c.enrolled),
                    queueMode: c.queueMode,
                    fifoLength: c.fifoLength,
                    forecast: c.forecast || null,
                    loadBalancedWeight: c.loadBalancedWeight,
                }));
            return { subjectCode, groups };
        }

        if (toolName === 'get_my_queue_status') {
            const subjectCode = String(args.subjectCode || '').trim().toUpperCase();
            const groups = liveCourses
                .filter((c) => c.subjectCode === subjectCode)
                .map((c) => ({
                    courseId: c.courseId,
                    queueMode: c.queueMode,
                    fifoLength: c.fifoLength,
                    estimatedQueueXRank: c.estimatedQueueXRank,
                    estimatedQueueXTotal: c.estimatedQueueXTotal,
                    note: 'Thứ hạng mang tính ước tính tại thời điểm hiện tại và có thể thay đổi.',
                }));
            return { subjectCode, queueStatus: groups };
        }

        if (toolName === 'simulate_clean_timetable') {
            const codes = Array.isArray(args.candidateSubjectCodes)
                ? args.candidateSubjectCodes.map((s) => String(s).trim().toUpperCase())
                : [];
            const filtered =
                codes.length > 0
                    ? liveCourses.filter((c) => codes.includes(c.subjectCode))
                    : liveCourses;

            const feasible = filtered
                .filter((c) => !c.conflictReport?.hasConflict)
                .sort((a, b) => (b.loadBalancedWeight || 0) - (a.loadBalancedWeight || 0))
                .map((c) => ({
                    courseId: c.courseId,
                    subjectCode: c.subjectCode,
                    enrolled: c.enrolled,
                    maxSlots: c.maxSlots,
                    queueMode: c.queueMode,
                    schedule: c.schedule,
                    loadBalancedWeight: c.loadBalancedWeight,
                }));

            const conflicts = filtered
                .filter((c) => c.conflictReport?.hasConflict)
                .map((c) => ({
                    courseId: c.courseId,
                    subjectCode: c.subjectCode,
                    conflicts: c.conflictReport.conflicts,
                }));

            return { feasible, conflicts };
        }

        return { error: `Unknown tool: ${toolName}` };
    }

    return {
        TOOL_DEFINITIONS,
        executeTool,
    };
}

module.exports = {
    TOOL_DEFINITIONS,
    createToolExecutor,
};
