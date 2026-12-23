import { useState, useEffect, useRef, useCallback } from 'react';
import {
    fetchAdvisorSummary,
    sendAdvisorIntent,
    sendAdvisorChat,
} from '../services/advisorApi';
import ProposedActionCard from './ProposedActionCard';

const PARTIAL_HIDDEN_INTENTS = new Set(['ANALYZE_ROADMAP', 'OVERLOAD_AND_ACCELERATION_CHECK']);

export default function StudyAdvisorWidget({ studentId, hasFloatingCart = false, onRefreshData, lang = 'vi' }) {
    const [isOpen, setIsOpen] = useState(false);
    const [contextStatus, setContextStatus] = useState('READY');
    const [persona, setPersona] = useState('STANDARD_PROGRESS');
    const [isMock, setIsMock] = useState(false);
    const [lastSource, setLastSource] = useState('Template 0-LLM');
    const [lastLatencyMs, setLastLatencyMs] = useState(null);
    const [chips, setChips] = useState([]);
    const [messages, setMessages] = useState([]);
    const [inputText, setInputText] = useState('');
    const [sending, setSending] = useState(false);
    const [lockSeconds, setLockSeconds] = useState(0);

    const buildingTimerRef = useRef(null);
    const buildingRetryRef = useRef(0);
    const messagesEndRef = useRef(null);

    const loadSummary = useCallback(async () => {
        if (!studentId) return;
        const data = await fetchAdvisorSummary(studentId);
        setContextStatus(data.contextStatus || 'READY');
        setPersona(data.personaBanner?.primaryPersona || 'STANDARD_PROGRESS');
        setIsMock(Boolean(data.isMock));
        if (data.latencyMs !== undefined) setLastLatencyMs(data.latencyMs);

        const nextChips = Array.isArray(data.chips) ? data.chips : [];
        setChips(
            data.contextStatus === 'PARTIAL'
                ? nextChips.filter((c) => !PARTIAL_HIDDEN_INTENTS.has(c.intentCode))
                : nextChips
        );

        setMessages((prev) => {
            if (prev.length > 0) return prev;
            return [
                {
                    id: `welcome-${Date.now()}`,
                    role: 'assistant',
                    text: data.greeting || (lang === 'en' ? 'Hello! How can I help with your registration?' : 'Xin chào! Tôi có thể hỗ trợ gì cho việc đăng ký môn học của bạn?'),
                    proposedActions: [],
                },
            ];
        });

        // EC-09: BUILDING -> background retry after 1500ms (max 3 retries)
        if (data.contextStatus === 'BUILDING' && buildingRetryRef.current < 3) {
            buildingRetryRef.current += 1;
            clearTimeout(buildingTimerRef.current);
            buildingTimerRef.current = setTimeout(() => {
                loadSummary();
            }, 1500);
        }
    }, [studentId, lang]);

    useEffect(() => {
        if (isOpen && messages.length === 0) {
            buildingRetryRef.current = 0;
            loadSummary();
        }
    }, [isOpen, messages.length, loadSummary]);

    useEffect(() => {
        return () => clearTimeout(buildingTimerRef.current);
    }, []);

    // EC-15: 60s countdown timer when locked
    useEffect(() => {
        if (lockSeconds <= 0) return undefined;
        const interval = setInterval(() => {
            setLockSeconds((prev) => (prev <= 1 ? 0 : prev - 1));
        }, 1000);
        return () => clearInterval(interval);
    }, [lockSeconds]);

    useEffect(() => {
        messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }, [messages]);

    async function handleChipClick(chip) {
        if (sending) return;
        setSending(true);
        setMessages((prev) => [
            ...prev,
            { id: `u-${Date.now()}`, role: 'user', text: chip.label },
        ]);

        const res = await sendAdvisorIntent(studentId, chip.intentCode, chip.params || {});
        setLastSource(res.source || 'Template 0-LLM');
        if (res.latencyMs !== undefined) setLastLatencyMs(res.latencyMs);
        setIsMock(Boolean(res.isMock));

        // Clicking a valid Hint Chip unlocks EC-15
        setLockSeconds(0);

        if (Array.isArray(res.chips) && res.chips.length > 0) {
            setChips(
                contextStatus === 'PARTIAL'
                    ? res.chips.filter((c) => !PARTIAL_HIDDEN_INTENTS.has(c.intentCode))
                    : res.chips
            );
        }

        setMessages((prev) => [
            ...prev,
            {
                id: `a-${Date.now()}`,
                role: 'assistant',
                text: res.reply,
                proposedActions: Array.isArray(res.proposedActions) ? res.proposedActions : [],
            },
        ]);
        setSending(false);
    }

    async function handleSendChat(e) {
        e.preventDefault();
        const trimmed = inputText.trim();
        if (!trimmed || sending || lockSeconds > 0) return;

        setInputText('');
        setSending(true);
        setMessages((prev) => [
            ...prev,
            { id: `u-${Date.now()}`, role: 'user', text: trimmed },
        ]);

        const res = await sendAdvisorChat(studentId, trimmed);
        setLastSource(res.source || (res.isFallback ? 'Fallback' : 'Groq AI'));
        if (res.latencyMs !== undefined) setLastLatencyMs(res.latencyMs);
        setIsMock(Boolean(res.isMock));

        if (res.inputLockedSeconds && res.inputLockedSeconds > 0) {
            setLockSeconds(res.inputLockedSeconds);
        }

        if (Array.isArray(res.chips) && res.chips.length > 0) {
            setChips(
                contextStatus === 'PARTIAL'
                    ? res.chips.filter((c) => !PARTIAL_HIDDEN_INTENTS.has(c.intentCode))
                    : res.chips
            );
        }

        setMessages((prev) => [
            ...prev,
            {
                id: `a-${Date.now()}`,
                role: 'assistant',
                text: res.reply,
                proposedActions: Array.isArray(res.proposedActions) ? res.proposedActions : [],
            },
        ]);
        setSending(false);
    }

    const bottomOffsetClass = hasFloatingCart ? 'bottom-64 sm:bottom-60' : 'bottom-4';

    return (
        <div className={`fixed ${bottomOffsetClass} right-4 z-50 transition-all`}>
            {isOpen ? (
                <div className="w-[380px] sm:w-[420px] max-w-[calc(100vw-24px)] h-[540px] max-h-[82vh] bg-[#F8F9FA] rounded-xl shadow-2xl border border-slate-300 flex flex-col overflow-hidden">
                    {/* Header */}
                    <div className="bg-[#005B7F] text-white px-4 py-3 flex items-center justify-between gap-2 shrink-0">
                        <div className="min-w-0">
                            <div className="flex items-center gap-2">
                                <span className="font-bold text-sm">🤖 EduPulseBot</span>
                                {isMock ? (
                                    <span className="bg-amber-400 text-amber-950 text-[9px] font-bold px-1.5 py-0.5 rounded">
                                        Mock Mode
                                    </span>
                                ) : null}
                            </div>
                            <div className="flex items-center flex-wrap gap-1.5 mt-1 text-[10px] text-sky-100">
                                <span className="bg-white/15 px-1.5 py-0.5 rounded font-mono">{persona}</span>
                                <span className="bg-white/15 px-1.5 py-0.5 rounded">{lastSource}</span>
                                {lastLatencyMs !== null ? (
                                    <span className="bg-white/15 px-1.5 py-0.5 rounded font-mono">{lastLatencyMs}ms</span>
                                ) : null}
                            </div>
                        </div>
                        <button
                            type="button"
                            onClick={() => setIsOpen(false)}
                            className="text-white/80 hover:text-white text-lg font-bold px-2 py-0.5 cursor-pointer"
                            aria-label="Close"
                        >
                            ✕
                        </button>
                    </div>

                    {/* EC-09 BUILDING status bar */}
                    {contextStatus === 'BUILDING' ? (
                        <div className="bg-sky-50 border-b border-sky-200 px-3 py-1.5 text-[11px] text-[#005B7F] font-medium flex items-center gap-2 shrink-0">
                            <span className="animate-spin">⏳</span>
                            <span>
                                {lang === 'en'
                                    ? 'Syncing academic profile...'
                                    : 'Đang đồng bộ hồ sơ học vụ...'}
                            </span>
                        </div>
                    ) : null}

                    {/* EC-10 PARTIAL warning banner */}
                    {contextStatus === 'PARTIAL' ? (
                        <div className="bg-amber-50 border-b border-amber-200 px-3 py-2 text-[11px] text-amber-900 shrink-0">
                            ⚠️{' '}
                            {lang === 'en'
                                ? 'Historical transcript temporarily unavailable — checking timetable conflicts for selected courses only.'
                                : 'Đang tạm thiếu dữ liệu bảng điểm lịch sử — chỉ kiểm tra trùng lịch trên các môn bạn chọn.'}
                        </div>
                    ) : null}

                    {/* Messages */}
                    <div className="flex-1 overflow-y-auto p-3 space-y-3">
                        {messages.map((m) => (
                            <div
                                key={m.id}
                                className={`flex flex-col ${m.role === 'user' ? 'items-end' : 'items-start'} space-y-1.5`}
                            >
                                <div
                                    className={`max-w-[88%] rounded-xl px-3 py-2 text-xs leading-relaxed whitespace-pre-wrap shadow-2xs ${
                                        m.role === 'user'
                                            ? 'bg-[#8C0000] text-white'
                                            : 'bg-white text-gray-800 border border-slate-200'
                                    }`}
                                >
                                    {m.text}
                                </div>

                                {Array.isArray(m.proposedActions) && m.proposedActions.length > 0 ? (
                                    <div className="w-[88%] space-y-1.5">
                                        {m.proposedActions.map((act) => (
                                            <ProposedActionCard
                                                key={act.actionId}
                                                action={act}
                                                studentId={studentId}
                                                onRefreshData={onRefreshData}
                                                lang={lang}
                                            />
                                        ))}
                                    </div>
                                ) : null}
                            </div>
                        ))}
                        <div ref={messagesEndRef} />
                    </div>

                    {/* Hint Chips */}
                    {chips.length > 0 ? (
                        <div className="px-3 py-2 bg-white border-t border-slate-200 flex flex-wrap gap-1.5 shrink-0">
                            {chips.map((chip) => (
                                <button
                                    key={chip.intentCode}
                                    type="button"
                                    disabled={sending}
                                    onClick={() => handleChipClick(chip)}
                                    className="text-[11px] font-medium px-2.5 py-1 rounded-full bg-sky-50 hover:bg-sky-100 text-[#005B7F] border border-sky-200 transition-colors cursor-pointer disabled:opacity-50"
                                >
                                    {chip.label}
                                </button>
                            ))}
                        </div>
                    ) : null}

                    {/* EC-15 Input + 0/400 counter + 60s lock */}
                    <form onSubmit={handleSendChat} className="p-2.5 bg-white border-t border-slate-200 space-y-1.5 shrink-0">
                        {lockSeconds > 0 ? (
                            <div className="text-[11px] text-[#8C0000] bg-rose-50 border border-rose-200 rounded px-2 py-1 font-medium">
                                🔒{' '}
                                {lang === 'en'
                                    ? `Input locked: ${lockSeconds}s — Please use Hint Chips above.`
                                    : `Ô nhập bị tạm khóa: ${lockSeconds}s — Vui lòng dùng các nút gợi ý bên trên.`}
                            </div>
                        ) : null}
                        <div className="flex items-end gap-2">
                            <div className="flex-1 relative">
                                <textarea
                                    rows={2}
                                    maxLength={400}
                                    disabled={lockSeconds > 0 || sending}
                                    value={inputText}
                                    onChange={(e) => setInputText(e.target.value)}
                                    onKeyDown={(e) => {
                                        if (e.key === 'Enter' && !e.shiftKey) {
                                            e.preventDefault();
                                            handleSendChat(e);
                                        }
                                    }}
                                    placeholder={
                                        lang === 'en'
                                            ? 'Ask about roadmap, conflicts, Queue X...'
                                            : 'Hỏi về lộ trình, trùng lịch, Queue X...'
                                    }
                                    className="w-full resize-none rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs focus:outline-none focus:border-[#005B7F] disabled:bg-gray-100"
                                />
                                <span className="absolute bottom-1.5 right-2 text-[10px] font-mono text-gray-400">
                                    {inputText.length}/400
                                </span>
                            </div>
                            <button
                                type="submit"
                                disabled={lockSeconds > 0 || sending || !inputText.trim()}
                                className="px-3 py-2 rounded-lg bg-[#005B7F] hover:bg-[#004866] disabled:bg-gray-300 text-white font-bold text-xs cursor-pointer transition-colors"
                            >
                                {lang === 'en' ? 'Send' : 'Gửi'}
                            </button>
                        </div>
                    </form>
                </div>
            ) : (
                <button
                    type="button"
                    onClick={() => setIsOpen(true)}
                    className="flex items-center gap-2 bg-[#005B7F] hover:bg-[#004866] text-white font-bold text-xs px-4 py-3 rounded-full shadow-xl border border-white/20 cursor-pointer transition-transform hover:scale-105"
                >
                    <span>🤖</span>
                    <span>EduPulseBot</span>
                </button>
            )}
        </div>
    );
}
