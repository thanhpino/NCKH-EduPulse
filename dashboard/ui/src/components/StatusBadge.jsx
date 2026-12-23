/**
 * StatusBadge — Status Indicator per course row (Phase 1 FIFO + Phase 2 Queue X)
 * Supports English/Vietnamese language switching.
 */
export default function StatusBadge({ status, position, eta, queueXTicket, lang }) {
    const currentLang = lang || (typeof window !== 'undefined' ? localStorage.getItem('appLang') || 'vi' : 'vi');

    const effectiveStatus = status === 'DONE' || queueXTicket?.status === 'DISPATCHED'
        ? 'DONE'
        : queueXTicket?.status === 'SKIPPED_ELIGIBILITY'
            ? 'SKIPPED_ELIGIBILITY'
            : queueXTicket?.status === 'WAITING_QUEUE_X'
                ? 'WAITING_QUEUE_X'
                : status;

    if (!effectiveStatus) return null;

    if (effectiveStatus === 'DONE') {
        return (
            <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-100 text-emerald-800 border border-emerald-300">
                🟢 {currentLang === 'en' ? 'Registered' : 'Đã đăng ký'}
            </span>
        );
    }

    if (effectiveStatus === 'WAITING_QUEUE_X') {
        const rank = queueXTicket?.rank ?? '?';
        const total = queueXTicket?.totalInQueue ?? '?';
        const score = queueXTicket?.seniorityScore ?? '—';
        return (
            <span
                title={`SeniorityScore: ${score}`}
                className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-purple-100 text-purple-900 border border-purple-300 shadow-xs cursor-help"
            >
                🟣 Queue X #{rank}/{total}
            </span>
        );
    }

    if (effectiveStatus === 'SKIPPED_ELIGIBILITY') {
        const rank = queueXTicket?.rank ?? '?';
        const reason = queueXTicket?.skipReason || (currentLang === 'en' ? 'Eligibility conflict' : 'Không đủ điều kiện');
        return (
            <span
                title={reason}
                className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-orange-100 text-orange-900 border border-orange-300 shadow-xs cursor-help"
            >
                ⚠️ {currentLang === 'en' ? `Held #${rank} (Waiting other group)` : `Giữ hạng #${rank} (Chờ nhóm khác)`}
            </span>
        );
    }

    if (effectiveStatus === 'course_full') {
        return (
            <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-red-100 text-red-800 border border-red-300 animate-pulse">
                🔴 {currentLang === 'en' ? 'Class Full' : 'Hết chỗ'}
            </span>
        );
    }

    if (effectiveStatus === 'waiting') {
        const seconds = eta ? Math.max(1, eta) : 2;
        const etaText = currentLang === 'en'
            ? (seconds >= 60 ? `~${Math.ceil(seconds / 60)} min` : `~${seconds}s`)
            : (seconds >= 60 ? `~${Math.ceil(seconds / 60)} phút` : `~${seconds}s`);

        return (
            <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-amber-100 text-amber-900 border border-amber-300 shadow-xs animate-pulse">
                🟡 {currentLang === 'en' ? `Queue ${position ? `#${position}` : '#1'} · ${etaText}` : `Hàng đợi ${position ? `#${position}` : '#1'} · ${etaText}`}
            </span>
        );
    }

    if (effectiveStatus === 'PENDING_ENTRY') {
        return (
            <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-purple-100 text-purple-900 border border-purple-300 shadow-xs animate-pulse">
                ⚡ {currentLang === 'en' ? 'Your turn! (Token Granted)' : 'Đến lượt! (Cấp Token)'}
            </span>
        );
    }

    // ACTIVE status
    return (
        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-blue-100 text-blue-800 border border-blue-300 animate-pulse">
            ⏳ {currentLang === 'en' ? 'Registering...' : 'Đang đăng ký...'}
        </span>
    );
}
