import { useState, useEffect, memo } from 'react';
import { useQueuePolling } from '../hooks/useQueuePolling';
import StatusBadge from './StatusBadge';
import {
    translateCourseName,
    translateInstructor,
    translateGroupLabel,
    translateCampus,
    formatCourseSchedule,
} from '../utils/i18n';

/**
 * CourseRow — Dòng môn học chuẩn giao diện Portal TDTU có Accordion chọn Ca/Nhóm học
 * Hỗ trợ dữ liệu đa chiều thật từ API + Queue X + song ngữ Anh / Việt.
 */
const CourseRow = memo(function CourseRow({
    course,
    selectedCourseIds,
    onToggleCourse,
    cart,
    queueXTicket,
    studentId,
    rowIndex,
    onStatusChange,
    onGroupChange,
    lang,
}) {
    const currentLang = lang || (typeof window !== 'undefined' ? localStorage.getItem('appLang') || 'vi' : 'vi');

    const groups = Array.isArray(course.groups) && course.groups.length > 0
        ? course.groups
        : [{
            courseId: course.courseId,
            groupCode: course.groupCode || course.group || '01',
            enrolled: course.enrolled ?? 0,
            maxSlots: course.maxSlots ?? 40,
            schedule: course.schedule,
            dayOfWeek: course.dayOfWeek,
            periods: course.periods,
            studyWeeks: course.studyWeeks,
            room: course.room,
            campus: course.campus,
            examSlot: course.examSlot,
            linkedLabCourseId: course.linkedLabCourseId || course.linkedLabId || null,
            instructor: course.instructor || 'TS. Nguyễn Văn A',
            loadBalancedWeight: course.loadBalancedWeight ?? 1,
        }];

    // Find if any group of this subject is already registered or in cart
    const registeredGroup = groups.find((g) => cart[g.courseId]?.status === 'DONE');
    const activeCartGroup = registeredGroup || groups.find((g) => cart[g.courseId]);

    const [selectedGroupId, setSelectedGroupId] = useState(
        () => activeCartGroup?.courseId || groups[0].courseId
    );
    const [isExpanded, setIsExpanded] = useState(false);

    useEffect(() => {
        if (activeCartGroup && activeCartGroup.courseId !== selectedGroupId) {
            setSelectedGroupId(activeCartGroup.courseId);
        }
    }, [activeCartGroup, selectedGroupId]);

    const activeGroup = groups.find((g) => g.courseId === selectedGroupId) || groups[0];
    const activeCartEntry = cart[activeGroup.courseId];

    const { status, position, eta } = useQueuePolling(
        activeCartEntry?.ticketId ?? null,
        activeGroup.courseId,
        studentId,
        activeCartEntry?.status ?? null,
        onStatusChange
    );

    const isFull = Number(activeGroup.enrolled) >= Number(activeGroup.maxSlots);
    const alreadyRegistered = status === 'DONE' || Boolean(registeredGroup);
    const isSelected = Boolean(selectedCourseIds?.has(activeGroup.courseId));

    // Identify recommended group (highest loadBalancedWeight among non-full groups)
    const availableGroups = groups.filter((g) => Number(g.enrolled) < Number(g.maxSlots));
    const bestGroupId = availableGroups.length > 1
        ? availableGroups.reduce((best, g) =>
            (g.loadBalancedWeight ?? 0) > (best.loadBalancedWeight ?? 0) ? g : best
        , availableGroups[0]).courseId
        : null;

    const handleGroupChange = (newCourseId, groupCode) => {
        setSelectedGroupId(newCourseId);
        onGroupChange?.(course.subjectCode || course.courseId, newCourseId, groupCode);
    };

    const rowBg = isSelected
        ? 'bg-[#FFF9C4]'
        : rowIndex % 2 === 0
            ? 'bg-white'
            : 'bg-[#FFFDF0]';

    const subjectCode = course.subjectCode || course.courseId;
    const displayCourseName = translateCourseName(subjectCode, course.courseName, currentLang);
    const displaySchedule = formatCourseSchedule(activeGroup, currentLang);
    const displayInstructor = translateInstructor(activeGroup.instructor, currentLang);
    const displayCampus = translateCampus(activeGroup.campus, currentLang);
    const labId = activeGroup.linkedLabCourseId || activeGroup.linkedLabId;
    const isRecommended = bestGroupId === activeGroup.courseId;

    return (
        <>
            <tr className={`border-b border-[#E8DCDC] hover:bg-[#FFF9C4] transition-colors text-xs ${rowBg}`}>
                {/* Checkbox */}
                <td className="p-2 text-center border-r border-[#E8DCDC]">
                    <input
                        type="checkbox"
                        checked={isSelected}
                        onChange={() => onToggleCourse(activeGroup.courseId)}
                        disabled={alreadyRegistered}
                        className="accent-[#8C0000] cursor-pointer h-3.5 w-3.5"
                    />
                </td>

                {/* Mã MH */}
                <td className="p-2 font-mono font-medium text-gray-800 border-r border-[#E8DCDC]">
                    <div>{activeGroup.courseId}</div>
                    {subjectCode !== activeGroup.courseId ? (
                        <div className="text-[10px] text-gray-400">{subjectCode}</div>
                    ) : null}
                </td>

                {/* Môn học & Nút mở danh sách nhóm */}
                <td className="p-2 font-medium text-gray-900 border-r border-[#E8DCDC]">
                    <div className="flex items-center justify-between gap-2">
                        <div className="space-y-0.5">
                            <div>{displayCourseName}</div>
                            <div className="flex flex-wrap gap-1">
                                {displayCampus ? (
                                    <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-100 text-slate-700 border border-slate-200 font-normal">
                                        📍 {displayCampus}
                                    </span>
                                ) : null}
                                {activeGroup.examSlot ? (
                                    <span className="text-[10px] px-1.5 py-0.5 rounded bg-sky-50 text-sky-800 border border-sky-200 font-mono font-normal">
                                        📝 {activeGroup.examSlot}
                                    </span>
                                ) : null}
                                {labId ? (
                                    <span className="text-[10px] px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-800 border border-indigo-200 font-normal">
                                        🧪 {currentLang === 'en' ? `Lab: ${labId}` : `Kèm TH: ${labId}`}
                                    </span>
                                ) : null}
                                {isRecommended ? (
                                    <span className="text-[10px] px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200 font-semibold">
                                        ✨ {currentLang === 'en' ? 'Low load · Recommended' : 'Ít đông · Khuyến nghị'}
                                    </span>
                                ) : null}
                            </div>
                        </div>

                        <button
                            type="button"
                            onClick={() => setIsExpanded(!isExpanded)}
                            className={`flex items-center gap-1 text-[11px] font-mono font-bold px-2 py-0.5 rounded border transition-all shrink-0 cursor-pointer ${
                                isExpanded
                                    ? 'bg-[#8C0000] text-white border-[#8C0000] shadow-sm'
                                    : 'bg-amber-100/90 hover:bg-amber-200 text-amber-900 border-amber-300 shadow-2xs'
                            }`}
                            title={currentLang === 'en' ? 'Click to view class section schedules and select group' : 'Bấm để xem lịch các ca học và chọn nhóm'}
                        >
                            <span>{translateGroupLabel(activeGroup.groupCode, currentLang)}</span>
                            <svg
                                className={`w-3.5 h-3.5 transition-transform duration-200 ${isExpanded ? 'rotate-180' : ''}`}
                                fill="none"
                                stroke="currentColor"
                                viewBox="0 0 24 24"
                            >
                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.5" d="M19 9l-7 7-7-7" />
                            </svg>
                        </button>
                    </div>
                </td>

                {/* Số TC */}
                <td className="p-2 text-center text-gray-700 font-mono border-r border-[#E8DCDC]">{course.credits || 3}</td>

                {/* Sĩ số SL/Tối đa + Pha hàng đợi */}
                <td className="p-2 text-center font-mono border-r border-[#E8DCDC]">
                    <div className={`font-bold ${isFull ? 'text-[#D32F2F]' : 'text-[#1976D2]'}`}>
                        {activeGroup.enrolled}/{activeGroup.maxSlots}
                    </div>
                    <div className="mt-0.5">
                        <span
                            className={`inline-block text-[9px] font-bold px-1.5 py-0.2 rounded-full border ${
                                isFull
                                    ? 'bg-purple-100 text-purple-800 border-purple-300'
                                    : 'bg-sky-50 text-sky-700 border-sky-200'
                            }`}
                        >
                            {isFull
                                ? (currentLang === 'en' ? 'Phase 2: Queue X' : 'Pha 2: Queue X')
                                : (currentLang === 'en' ? 'Phase 1: FIFO' : 'Pha 1: FIFO')}
                        </span>
                    </div>
                </td>

                {/* Lịch học */}
                <td className="p-2 text-gray-700 font-mono text-[11px] border-r border-[#E8DCDC]">
                    <span className="font-semibold text-amber-800 bg-amber-50 px-1 py-0.5 rounded border border-amber-200 mr-1 text-[10px]">
                        {activeGroup.groupCode}
                    </span>
                    {displaySchedule}
                </td>

                {/* Giảng viên */}
                <td className="p-2 text-gray-700 border-r border-[#E8DCDC]">
                    {displayInstructor}
                </td>

                {/* Trạng thái */}
                <td className="p-2">
                    <StatusBadge
                        status={status}
                        position={position}
                        eta={eta}
                        queueXTicket={queueXTicket}
                        lang={currentLang}
                    />
                </td>
            </tr>

            {isExpanded &&
                groups.map((g) => {
                    const isThisGroupSelected = selectedGroupId === g.courseId;
                    const gFull = Number(g.enrolled) >= Number(g.maxSlots);
                    const gSchedule = formatCourseSchedule(g, currentLang);
                    const gInstructor = translateInstructor(g.instructor, currentLang);
                    const gCampus = translateCampus(g.campus, currentLang);
                    const gRec = bestGroupId === g.courseId;

                    return (
                        <tr
                            key={g.courseId}
                            onClick={() => {
                                if (!alreadyRegistered) {
                                    handleGroupChange(g.courseId, g.groupCode);
                                    if (!selectedCourseIds?.has(g.courseId)) {
                                        onToggleCourse(g.courseId, activeGroup.courseId);
                                    }
                                }
                            }}
                            className={`border-b text-xs transition-all cursor-pointer ${
                                isThisGroupSelected
                                    ? 'bg-[#FCD8D8] text-[#8C0000] font-semibold border-l-4 border-l-[#8C0000] border-b-rose-300'
                                    : 'bg-[#FFF5F5] hover:bg-[#FDE8E8] text-gray-800 border-b-rose-200/80'
                            } ${alreadyRegistered ? 'opacity-60 cursor-not-allowed' : ''}`}
                        >
                            <td colSpan={3} className="p-2 border-r border-rose-200/70">
                                <div className="flex items-center flex-wrap gap-2 pl-3">
                                    <span className="text-[#8C0000] font-bold text-xs">↳</span>
                                    <input
                                        type="radio"
                                        name={`group-${subjectCode}`}
                                        checked={isThisGroupSelected}
                                        onChange={() => handleGroupChange(g.courseId, g.groupCode)}
                                        disabled={alreadyRegistered}
                                        className="accent-[#8C0000] cursor-pointer h-3.5 w-3.5"
                                    />
                                    <span className={`font-mono text-xs ${isThisGroupSelected ? 'font-bold text-[#8C0000]' : 'text-gray-800'}`}>
                                        {g.courseId} ({translateGroupLabel(g.groupCode, currentLang)})
                                    </span>
                                    {gRec ? (
                                        <span className="bg-emerald-100 text-emerald-800 text-[10px] font-bold px-1.5 py-0.2 rounded border border-emerald-300">
                                            ✨ {currentLang === 'en' ? 'Recommended' : 'Khuyến nghị'}
                                        </span>
                                    ) : null}
                                    {gFull ? (
                                        <span className="bg-purple-100 text-purple-800 text-[10px] font-bold px-1.5 py-0.2 rounded border border-purple-300">
                                            Queue X
                                        </span>
                                    ) : null}
                                </div>
                            </td>

                            <td colSpan={3} className="p-2 font-mono text-[11px] border-r border-rose-200/70">
                                <span className={`font-bold mr-2 ${gFull ? 'text-red-600' : 'text-blue-700'}`}>
                                    [{g.enrolled}/{g.maxSlots}]
                                </span>
                                <span className={isThisGroupSelected ? 'text-gray-900 font-semibold' : 'text-gray-700'}>
                                    {gSchedule} {gCampus ? `· ${gCampus}` : ''}
                                </span>
                            </td>

                            <td colSpan={2} className="p-2 text-gray-800">
                                <span className={isThisGroupSelected ? 'text-[#8C0000] font-bold' : 'text-gray-700'}>
                                    {gInstructor}
                                </span>
                            </td>
                        </tr>
                    );
                })}
        </>
    );
});

export default CourseRow;
