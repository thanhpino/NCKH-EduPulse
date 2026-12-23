import { useState } from 'react';
import { GATEWAY_URL } from '../services/advisorApi';

export default function ProposedActionCard({ action, studentId, onRefreshData, lang = 'vi' }) {
    const [status, setStatus] = useState('idle'); // 'idle' | 'submitting' | 'stale_409' | 'success' | 'error'
    const [message, setMessage] = useState('');

    const isOverflowAction = action.actionType === 'JOIN_OVERFLOW_QUEUE_X' || status === 'stale_409';
    const timeText = action.generatedAt
        ? new Date(action.generatedAt).toLocaleTimeString(lang === 'en' ? 'en-US' : 'vi-VN', {
              hour: '2-digit',
              minute: '2-digit',
              second: '2-digit',
          })
        : '';

    async function executeAction() {
        setStatus('submitting');
        setMessage('');

        try {
            let url = `${GATEWAY_URL}/api/queue/join`;
            let method = 'POST';
            let body = { studentId, courseId: action.courseId };

            if (isOverflowAction) {
                url = `${GATEWAY_URL}/api/queue-x/join`;
                body = {
                    studentId,
                    subjectCode: action.subjectCode || String(action.courseId).split('_')[0],
                    preferredCourseId: action.courseId,
                };
            } else if (action.actionType === 'UNREGISTER') {
                url = `${GATEWAY_URL}/api/unregister`;
                method = 'DELETE';
            }

            const res = await fetch(url, {
                method,
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(body),
            });
            const data = await res.json().catch(() => ({}));

            if (
                res.status === 409 &&
                !isOverflowAction &&
                (data.code === 'course_full_overflow_available' || data.status === 'course_full')
            ) {
                setStatus('stale_409');
                setMessage(
                    lang === 'en'
                        ? 'This section just filled up! Switch to Queue X below.'
                        : 'Lớp vừa đầy chỗ! Bấm nút bên dưới để chuyển sang Hàng đợi X.'
                );
                return;
            }

            if (!res.ok) {
                setStatus('error');
                setMessage(data.error || `HTTP ${res.status}`);
                return;
            }

            setStatus('success');
            setMessage(
                isOverflowAction
                    ? (lang === 'en'
                        ? `Joined Queue X (#${data.rank ?? 1})`
                        : `Đã vào Hàng đợi X (Hạng #${data.rank ?? 1})`)
                    : (lang === 'en' ? 'Action executed!' : 'Đã thực hiện thành công!')
            );
            onRefreshData?.();
        } catch (err) {
            setStatus('error');
            setMessage(err.message);
        }
    }

    return (
        <div className="bg-white border border-slate-200 rounded-lg p-2.5 shadow-2xs space-y-1.5 text-xs">
            <div className="flex items-start justify-between gap-2">
                <div>
                    <p className="font-bold text-[#005B7F]">{action.label || action.courseId}</p>
                    <p className="text-[10px] text-gray-500 font-mono">
                        {action.courseId} · {action.actionType} {timeText ? `· ${timeText}` : ''}
                    </p>
                </div>
            </div>

            {status === 'error' && message ? (
                <div className="bg-red-50 border border-red-200 text-red-700 text-[11px] rounded px-2 py-1">
                    ⚠️ {message}
                </div>
            ) : null}

            {status === 'stale_409' && message ? (
                <div className="bg-amber-50 border border-amber-200 text-amber-900 text-[11px] rounded px-2 py-1">
                    {message}
                </div>
            ) : null}

            {status === 'success' ? (
                <div className="bg-emerald-50 border border-emerald-200 text-emerald-800 text-[11px] font-semibold rounded px-2 py-1">
                    ✅ {message}
                </div>
            ) : (
                <button
                    type="button"
                    disabled={status === 'submitting'}
                    onClick={executeAction}
                    className={`w-full py-1.5 px-2.5 rounded font-bold text-[11px] text-white transition-all cursor-pointer disabled:opacity-60 ${
                        status === 'stale_409'
                            ? 'bg-linear-to-r from-purple-700 to-amber-600 hover:from-purple-800 hover:to-amber-700'
                            : action.actionType === 'JOIN_OVERFLOW_QUEUE_X'
                              ? 'bg-purple-700 hover:bg-purple-800'
                              : 'bg-[#005B7F] hover:bg-[#004866]'
                    }`}
                >
                    {status === 'submitting'
                        ? (lang === 'en' ? 'Processing...' : 'Đang thực hiện...')
                        : status === 'stale_409'
                          ? (lang === 'en'
                              ? '[Section Full — Switch to Queue X]'
                              : '[Lớp vừa đầy — Chuyển sang Hàng đợi Linh động X]')
                          : (lang === 'en' ? 'Confirm Action' : 'Xác nhận thực hiện')}
                </button>
            )}
        </div>
    );
}
