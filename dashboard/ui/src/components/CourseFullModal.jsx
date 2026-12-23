/**
 * CourseFullModal — Popup xử lý 409 course_full_overflow_available (EC-01 / EC-13)
 * Hiển thị song song: nhóm khác còn chỗ + nút Tham gia Hàng đợi Linh động X.
 */
import { translateCourseName, translateInstructor, formatCourseSchedule } from '../utils/i18n';

export default function CourseFullModal({
    isOpen,
    courseName,
    courseId,
    subjectCode,
    group,
    groups,
    onSelectGroup,
    onJoinQueueX,
    joiningQueueX,
    queueXError,
    onClose,
    lang,
}) {
    const currentLang = lang || (typeof window !== 'undefined' ? localStorage.getItem('appLang') || 'vi' : 'vi');

    if (!isOpen) return null;

    const resolvedSubject = subjectCode || String(courseId || '').split('_')[0];
    const otherAvailableGroups = (groups || [])
        .filter((g) => g.courseId !== courseId && Number(g.enrolled) < Number(g.maxSlots))
        .sort((a, b) => (b.loadBalancedWeight ?? 0) - (a.loadBalancedWeight ?? 0));

    const allGroupsFull = otherAvailableGroups.length === 0;
    const displayCourseName = translateCourseName(resolvedSubject, courseName || courseId, currentLang);

    return (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm animate-fade-in">
            <div className="bg-white rounded-xl shadow-2xl w-full max-w-md mx-4 overflow-hidden border border-red-100">
                {/* Header */}
                <div className="bg-linear-to-r from-[#8C0000] to-rose-600 px-6 py-4 flex items-center gap-3">
                    <div className="shrink-0 bg-white/20 rounded-full p-2">
                        <svg className="w-6 h-6 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path
                                strokeLinecap="round"
                                strokeLinejoin="round"
                                strokeWidth={2}
                                d="M12 9v2m0 4h.01M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z"
                            />
                        </svg>
                    </div>
                    <div>
                        <h2 className="text-white font-bold text-base">
                            {allGroupsFull
                                ? (currentLang === 'en' ? 'All Groups Are Full!' : 'Tất cả nhóm đã đủ sĩ số!')
                                : (currentLang === 'en' ? `Group ${group || courseId} Is Full!` : `Nhóm ${group || courseId} đã đủ sĩ số!`)}
                        </h2>
                        <p className="text-red-100 text-xs">
                            {currentLang === 'en'
                                ? 'Switch to an available group or join Priority Queue X'
                                : 'Chọn nhóm khác còn chỗ hoặc tham gia Hàng đợi Linh động X'}
                        </p>
                    </div>
                </div>

                {/* Body */}
                <div className="px-6 py-5 space-y-4">
                    {/* Course badge */}
                    <div className="bg-red-50 border border-red-200 rounded-lg p-3 flex items-start gap-3">
                        <span className="text-red-500 text-lg mt-0.5">📚</span>
                        <div className="flex-1 min-w-0">
                            <p className="font-bold text-red-800 text-sm">{courseId}</p>
                            {displayCourseName ? (
                                <p className="text-red-600 text-xs mt-0.5 truncate">{displayCourseName}</p>
                            ) : null}
                            <p className="text-red-700 text-[11px] mt-1 font-medium">
                                {currentLang === 'en' ? `Subject: ${resolvedSubject}` : `Mã học phần: ${resolvedSubject}`}
                            </p>
                        </div>
                        <span className="ml-auto bg-red-600 text-white text-[10px] font-bold px-2 py-0.5 rounded-full whitespace-nowrap">
                            {currentLang === 'en' ? 'FULL' : 'HẾT CHỖ'}
                        </span>
                    </div>

                    {/* Alternative available groups */}
                    {!allGroupsFull ? (
                        <div className="bg-emerald-50 border border-emerald-200 rounded-lg p-3 space-y-2">
                            <p className="text-emerald-800 font-semibold text-xs uppercase tracking-wide flex items-center gap-1.5">
                                <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
                                </svg>
                                {currentLang === 'en'
                                    ? 'Other available groups — click to register immediately'
                                    : 'Nhóm khác còn chỗ — bấm để đăng ký ngay'}
                            </p>
                            <div className="space-y-1.5 max-h-40 overflow-y-auto pr-1">
                                {otherAvailableGroups.map((g, idx) => (
                                    <button
                                        key={g.courseId}
                                        type="button"
                                        onClick={() => onSelectGroup?.(g.courseId)}
                                        className="w-full text-left flex items-center gap-2 bg-white border border-emerald-200 rounded-md px-3 py-2 hover:bg-emerald-100 transition-colors cursor-pointer"
                                    >
                                        <span className="bg-emerald-600 text-white text-[10px] font-bold px-1.5 py-0.5 rounded shrink-0">
                                            {g.groupCode || g.group}
                                        </span>
                                        <div className="flex-1 min-w-0">
                                            <p className="text-xs font-medium text-gray-800 truncate">
                                                {formatCourseSchedule(g, currentLang)}
                                            </p>
                                            <p className="text-[11px] text-gray-500 truncate">
                                                {translateInstructor(g.instructor, currentLang)} · {g.enrolled}/{g.maxSlots}
                                            </p>
                                        </div>
                                        {idx === 0 ? (
                                            <span className="bg-emerald-100 text-emerald-800 text-[10px] font-bold px-1.5 py-0.5 rounded border border-emerald-300 shrink-0">
                                                {currentLang === 'en' ? 'Recommended' : 'Khuyến nghị'}
                                            </span>
                                        ) : null}
                                    </button>
                                ))}
                            </div>
                        </div>
                    ) : null}

                    {/* Queue X CTA */}
                    <div className="bg-purple-50 border border-purple-200 rounded-lg p-3 space-y-2.5">
                        <div className="flex items-start gap-2">
                            <span className="text-base">🟣</span>
                            <div className="text-xs text-purple-900">
                                <p className="font-bold">
                                    {currentLang === 'en'
                                        ? 'Phase 2: Dynamic Overflow Queue X'
                                        : 'Pha 2: Hàng đợi Linh động X (Ưu tiên thâm niên)'}
                                </p>
                                <p className="text-[11px] text-purple-700 mt-0.5">
                                    {currentLang === 'en'
                                        ? 'Automatically ranks students by SeniorityScore and assigns seats when Admin expands capacity.'
                                        : 'Xếp hạng tự động theo thâm niên & tự động gán lớp khi Admin mở thêm sĩ số.'}
                                </p>
                            </div>
                        </div>

                        {queueXError ? (
                            <p className="text-xs text-red-700 bg-red-100 border border-red-200 rounded px-2 py-1">
                                {queueXError}
                            </p>
                        ) : null}

                        <button
                            type="button"
                            disabled={joiningQueueX}
                            onClick={() => onJoinQueueX?.(resolvedSubject, courseId)}
                            className="w-full py-2.5 px-3 bg-linear-to-r from-purple-700 to-indigo-600 hover:from-purple-800 hover:to-indigo-700 disabled:opacity-60 text-white font-bold text-xs rounded-lg shadow transition-all active:scale-95 cursor-pointer"
                        >
                            {joiningQueueX
                                ? (currentLang === 'en' ? 'Joining Queue X...' : 'Đang vào Hàng đợi X...')
                                : (currentLang === 'en'
                                    ? 'Join Dynamic Overflow Queue X (Seniority Priority)'
                                    : 'Tham gia Hàng đợi Linh động X (Ưu tiên thâm niên)')}
                        </button>
                    </div>
                </div>

                {/* Footer */}
                <div className="px-6 pb-5">
                    <button
                        type="button"
                        onClick={onClose}
                        className="w-full py-2 bg-[#005B7F] hover:bg-[#004866] text-white font-semibold text-xs rounded-lg shadow transition-all cursor-pointer"
                    >
                        {currentLang === 'en' ? 'Close' : 'Đóng'}
                    </button>
                </div>
            </div>
        </div>
    );
}
