import { useState, useEffect, useCallback, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';

const GATEWAY_URL = import.meta.env.VITE_GATEWAY_URL || 'http://localhost:3002';
const MOCK_BACKEND_URL = import.meta.env.VITE_MOCK_BACKEND_URL || 'http://localhost:3010';

export default function Admin() {
    const navigate = useNavigate();
    const [lang, setLang] = useState(() => localStorage.getItem('appLang') || 'vi');
    const [autoRefresh, setAutoRefresh] = useState(true);
    const [overview, setOverview] = useState({
        systemPhase: 'PRE_REGISTRATION',
        gatewayBatchSize: 10,
        coursesLive: [],
        queues: {},
        recentDispatches: [],
    });
    const [selectedCourseId, setSelectedCourseId] = useState('CS501_N01');
    const [addSlots, setAddSlots] = useState(5);
    const [selectedSubject, setSelectedSubject] = useState('CS501');
    const [dispatching, setDispatching] = useState(false);
    const [resetting, setResetting] = useState(false);
    const [dispatchLog, setDispatchLog] = useState(null);
    const [statusMessage, setStatusMessage] = useState('');

    const fetchOverview = useCallback(async () => {
        try {
            const res = await fetch(`${GATEWAY_URL}/api/admin/queue-x/overview`);
            if (!res.ok) return;
            const data = await res.json();
            setOverview(data);
        } catch (_) {
            // Keep last snapshot when polling
        }
    }, []);

    useEffect(() => {
        fetchOverview();
        if (!autoRefresh) return undefined;
        const timer = setInterval(fetchOverview, 1500);
        return () => clearInterval(timer);
    }, [autoRefresh, fetchOverview]);

    const totalFifoWaiting = useMemo(
        () => (overview.coursesLive || []).reduce((sum, c) => sum + Number(c.fifoLength || 0), 0),
        [overview.coursesLive]
    );

    const subjectKeys = useMemo(() => Object.keys(overview.queues || {}), [overview.queues]);

    const totalQueueXWaiting = useMemo(
        () =>
            Object.values(overview.queues || {}).reduce(
                (sum, list) => sum + (Array.isArray(list) ? list.length : 0),
                0
            ),
        [overview.queues]
    );

    const activeQueueList = useMemo(() => {
        const q = overview.queues || {};
        if (q[selectedSubject]) return q[selectedSubject];
        return subjectKeys.length > 0 ? q[subjectKeys[0]] || [] : [];
    }, [overview.queues, selectedSubject, subjectKeys]);

    async function handleResetDemo() {
        setResetting(true);
        setStatusMessage('');
        const started = performance.now();
        try {
            const resetRes = await fetch(`${GATEWAY_URL}/api/queue/reset`, { method: 'POST' });
            if (!resetRes.ok) {
                throw new Error(`HTTP ${resetRes.status}`);
            }
            const elapsed = Math.round(performance.now() - started);
            setDispatchLog(null);
            setStatusMessage(
                lang === 'en'
                    ? `Demo reset completed in ${elapsed}ms`
                    : `Đã reset dữ liệu Demo trong ${elapsed}ms`
            );
            await fetchOverview();
        } catch (err) {
            setStatusMessage(`Reset error: ${err.message}`);
        } finally {
            setResetting(false);
        }
    }

    async function handleExpandAndDispatch() {
        if (!selectedCourseId || Number(addSlots) < 1) return;
        setDispatching(true);
        setStatusMessage('');
        try {
            const res = await fetch(
                `${GATEWAY_URL}/api/admin/courses/${encodeURIComponent(selectedCourseId)}/expand-and-dispatch`,
                {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ addSlots: Number(addSlots) }),
                }
            );
            const data = await res.json();
            if (!res.ok) {
                setStatusMessage(data.error || `HTTP ${res.status}`);
            } else {
                setDispatchLog(data);
                await fetchOverview();
            }
        } catch (err) {
            setStatusMessage(err.message);
        } finally {
            setDispatching(false);
        }
    }

    const latestDispatch = dispatchLog || (overview.recentDispatches && overview.recentDispatches[0]) || null;

    return (
        <div className="min-h-screen bg-[#F8F9FA] text-gray-800 font-sans pb-12">
            {/* Top Bar */}
            <nav className="bg-[#005B7F] text-white px-4 sm:px-6 py-3 flex flex-wrap items-center justify-between gap-3 shadow-md">
                <div className="flex items-center gap-3">
                    <span className="bg-white text-[#005B7F] px-2 py-0.5 rounded font-black text-xs">EDU PULSE</span>
                    <h1 className="font-bold text-sm sm:text-base">
                        {lang === 'en' ? 'Admin Queue X & Dynamic Dispatcher Panel' : 'Bảng Điều Phối Queue X & Dự Báo Sĩ Số'}
                    </h1>
                </div>
                <div className="flex items-center flex-wrap gap-2 text-xs">
                    <button
                        type="button"
                        onClick={() => setAutoRefresh((v) => !v)}
                        className={`px-3 py-1.5 rounded font-semibold border cursor-pointer ${
                            autoRefresh
                                ? 'bg-emerald-600 border-emerald-400 text-white'
                                : 'bg-white/10 border-white/30 text-white'
                        }`}
                    >
                        {autoRefresh
                            ? (lang === 'en' ? 'Auto-Refresh: ON (1.5s)' : 'Tự làm mới: BẬT (1.5s)')
                            : (lang === 'en' ? 'Auto-Refresh: OFF' : 'Tự làm mới: TẮT')}
                    </button>
                    <button
                        type="button"
                        disabled={resetting}
                        onClick={handleResetDemo}
                        className="px-3 py-1.5 rounded font-bold bg-[#8C0000] hover:bg-red-900 text-white cursor-pointer disabled:opacity-60"
                    >
                        {resetting
                            ? (lang === 'en' ? 'Resetting...' : 'Đang Reset...')
                            : (lang === 'en' ? 'Reset Demo (< 3s)' : 'Reset Demo (< 3s)')}
                    </button>
                    <button
                        type="button"
                        onClick={() => navigate('/register')}
                        className="px-3 py-1.5 rounded bg-white/15 hover:bg-white/25 text-white font-semibold cursor-pointer"
                    >
                        /register
                    </button>
                    <button
                        type="button"
                        onClick={() => navigate('/login')}
                        className="px-3 py-1.5 rounded bg-white/15 hover:bg-white/25 text-white font-semibold cursor-pointer"
                    >
                        /login
                    </button>
                    <button
                        type="button"
                        onClick={() => {
                            const next = lang === 'vi' ? 'en' : 'vi';
                            setLang(next);
                            localStorage.setItem('appLang', next);
                        }}
                        className="px-2.5 py-1.5 rounded bg-white/15 hover:bg-white/25 font-bold cursor-pointer"
                    >
                        {lang.toUpperCase()}
                    </button>
                </div>
            </nav>

            <div className="max-w-7xl mx-auto px-4 sm:px-6 py-5 space-y-5">
                {statusMessage ? (
                    <div className="bg-sky-50 border border-sky-200 text-[#005B7F] text-xs font-semibold px-4 py-2.5 rounded-lg">
                        {statusMessage}
                    </div>
                ) : null}

                {/* Block 1: Live KPIs */}
                <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                    <div className="bg-white rounded-xl border border-slate-200 p-4 shadow-2xs">
                        <div className="text-[11px] font-semibold text-gray-500 uppercase">System Phase</div>
                        <div className="text-lg font-black text-[#005B7F] mt-1 font-mono">{overview.systemPhase}</div>
                    </div>
                    <div className="bg-white rounded-xl border border-slate-200 p-4 shadow-2xs">
                        <div className="text-[11px] font-semibold text-gray-500 uppercase">gatewayBatchSize</div>
                        <div className="text-lg font-black text-emerald-700 mt-1 font-mono">{overview.gatewayBatchSize}</div>
                    </div>
                    <div className="bg-white rounded-xl border border-slate-200 p-4 shadow-2xs">
                        <div className="text-[11px] font-semibold text-gray-500 uppercase">
                            {lang === 'en' ? 'FIFO Waiting' : 'Đang chờ Pha 1 (FIFO)'}
                        </div>
                        <div className="text-lg font-black text-amber-700 mt-1 font-mono">{totalFifoWaiting}</div>
                    </div>
                    <div className="bg-white rounded-xl border border-slate-200 p-4 shadow-2xs">
                        <div className="text-[11px] font-semibold text-gray-500 uppercase">
                            {lang === 'en' ? 'Queue X Waiting' : 'Đang chờ Pha 2 (Queue X)'}
                        </div>
                        <div className="text-lg font-black text-purple-800 mt-1 font-mono">{totalQueueXWaiting}</div>
                    </div>
                </div>

                {/* Block 2: Course Capacity & OLS Forecast */}
                <div className="bg-white rounded-xl border border-slate-200 shadow-2xs overflow-hidden">
                    <div className="bg-[#005B7F] text-white px-4 py-2.5 text-xs font-bold flex justify-between items-center">
                        <span>{lang === 'en' ? 'Course Capacity & OLS Forecast' : 'Tình trạng Lớp học & Dự báo OLS'}</span>
                        <span className="font-mono text-sky-100">{(overview.coursesLive || []).length} courses</span>
                    </div>
                    <div className="overflow-x-auto">
                        <table className="w-full text-left text-xs border-collapse">
                            <thead className="bg-slate-100 text-gray-700 font-bold text-[11px]">
                                <tr>
                                    <th className="p-2.5 border-b">courseId</th>
                                    <th className="p-2.5 border-b">enrolled / maxSlots</th>
                                    <th className="p-2.5 border-b">queueMode</th>
                                    <th className="p-2.5 border-b text-center">fifoLength</th>
                                    <th className="p-2.5 border-b text-center">loadBalancedWeight</th>
                                    <th className="p-2.5 border-b">OLS Forecast</th>
                                </tr>
                            </thead>
                            <tbody>
                                {(overview.coursesLive || []).map((c) => {
                                    const pct = Math.min(100, Math.round((c.enrolled / Math.max(1, c.maxSlots)) * 100));
                                    const isFull = c.enrolled >= c.maxSlots;
                                    return (
                                        <tr key={c.courseId} className="border-b border-slate-100 hover:bg-slate-50">
                                            <td className="p-2.5 font-mono font-bold text-gray-900">{c.courseId}</td>
                                            <td className="p-2.5 w-48">
                                                <div className="flex justify-between font-mono text-[11px] mb-1">
                                                    <span className={isFull ? 'text-[#8C0000] font-bold' : 'text-[#005B7F] font-bold'}>
                                                        {c.enrolled}/{c.maxSlots}
                                                    </span>
                                                    <span>{pct}%</span>
                                                </div>
                                                <div className="w-full h-1.5 bg-gray-200 rounded-full overflow-hidden">
                                                    <div
                                                        className={`h-full ${isFull ? 'bg-[#8C0000]' : 'bg-[#005B7F]'}`}
                                                        style={{ width: `${pct}%` }}
                                                    />
                                                </div>
                                            </td>
                                            <td className="p-2.5">
                                                <span
                                                    className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                                                        isFull
                                                            ? 'bg-purple-100 text-purple-900'
                                                            : 'bg-sky-100 text-sky-800'
                                                    }`}
                                                >
                                                    {c.queueMode}
                                                </span>
                                            </td>
                                            <td className="p-2.5 text-center font-mono">{c.fifoLength}</td>
                                            <td className="p-2.5 text-center font-mono">{c.loadBalancedWeight}</td>
                                            <td className="p-2.5 font-mono text-[11px]">
                                                {c.forecast ? (
                                                    <span className="text-amber-800">
                                                        {c.forecast.estimatedSecondsToFullRange?.join('-')}s (slope {c.forecast.fillSlopePerTick}, {c.forecast.confidence})
                                                    </span>
                                                ) : (
                                                    <span className="text-gray-400">Cold start (n &lt; 5)</span>
                                                )}
                                            </td>
                                        </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                    </div>
                </div>

                {/* Block 3: Class Y Dispatcher Control */}
                <div className="bg-white rounded-xl border border-rose-200 shadow-2xs overflow-hidden">
                    <div className="bg-[#8C0000] text-white px-4 py-2.5 text-xs font-bold">
                        {lang === 'en' ? 'Class Y Expansion & Dynamic Dispatcher' : 'Điều phối Lớp Y & Xả Hàng đợi Linh động X'}
                    </div>
                    <div className="p-4 space-y-4">
                        <div className="flex flex-wrap items-end gap-3">
                            <div>
                                <label className="block text-[11px] font-semibold text-gray-600 mb-1">
                                    {lang === 'en' ? 'Target Course (Class Y)' : 'Chọn lớp mở thêm (Lớp Y)'}
                                </label>
                                <select
                                    value={selectedCourseId}
                                    onChange={(e) => setSelectedCourseId(e.target.value)}
                                    className="border border-slate-300 rounded-lg px-3 py-2 text-xs font-mono bg-white"
                                >
                                    {(overview.coursesLive || []).length > 0 ? (
                                        overview.coursesLive.map((c) => (
                                            <option key={c.courseId} value={c.courseId}>
                                                {c.courseId} ({c.enrolled}/{c.maxSlots})
                                            </option>
                                        ))
                                    ) : (
                                        <option value="CS501_N01">CS501_N01</option>
                                    )}
                                </select>
                            </div>

                            <div>
                                <label className="block text-[11px] font-semibold text-gray-600 mb-1">+Slots</label>
                                <input
                                    type="number"
                                    min={1}
                                    value={addSlots}
                                    onChange={(e) => setAddSlots(Number(e.target.value))}
                                    className="w-24 border border-slate-300 rounded-lg px-3 py-2 text-xs font-mono"
                                />
                            </div>

                            <div className="flex items-center gap-1.5">
                                {[1, 5, 20, 50].map((n) => (
                                    <button
                                        key={n}
                                        type="button"
                                        onClick={() => setAddSlots(n)}
                                        className="px-2.5 py-2 rounded-lg border border-slate-300 bg-slate-50 hover:bg-slate-100 text-xs font-mono font-bold cursor-pointer"
                                    >
                                        +{n}
                                    </button>
                                ))}
                            </div>

                            <button
                                type="button"
                                disabled={dispatching}
                                onClick={handleExpandAndDispatch}
                                className="px-4 py-2 rounded-lg bg-[#8C0000] hover:bg-red-900 disabled:opacity-60 text-white font-bold text-xs shadow cursor-pointer"
                            >
                                {dispatching
                                    ? (lang === 'en' ? 'Dispatching...' : 'Đang điều phối...')
                                    : (lang === 'en'
                                        ? 'Expand Class Y (+Slots) & Dispatch Queue X'
                                        : 'Tăng sĩ số Lớp Y (+Slots) & Điều phối Queue X')}
                            </button>
                        </div>

                        {latestDispatch ? (
                            <div className="bg-slate-50 border border-slate-200 rounded-lg p-3 space-y-2 text-xs">
                                <div className="flex flex-wrap gap-4 font-mono text-[11px]">
                                    <span>
                                        Course: <strong>{latestDispatch.courseId}</strong> (+{latestDispatch.addedSlots})
                                    </span>
                                    <span>
                                        gatewayBatchSize: <strong>{latestDispatch.gatewayBatchSize}</strong>
                                    </span>
                                    <span>
                                        Batches: <strong>{latestDispatch.batchesExecuted}</strong> ({JSON.stringify(latestDispatch.batchSizes || [])})
                                    </span>
                                    <span>
                                        Duration: <strong>{latestDispatch.dispatchDurationMs}ms</strong>
                                    </span>
                                </div>
                                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                                    <div className="bg-emerald-50 border border-emerald-200 rounded p-2">
                                        <div className="font-bold text-emerald-800 mb-1">
                                            ✅ Dispatched ({(latestDispatch.dispatched || []).length})
                                        </div>
                                        <div className="font-mono text-[11px] text-emerald-900 max-h-28 overflow-y-auto">
                                            {(latestDispatch.dispatched || []).map((d) => (
                                                <div key={d.studentId}>
                                                    #{d.rank} {d.studentId} → slot {d.position}
                                                </div>
                                            ))}
                                        </div>
                                    </div>
                                    <div className="bg-orange-50 border border-orange-200 rounded p-2">
                                        <div className="font-bold text-orange-900 mb-1">
                                            ⚠️ Skipped / Held Rank ({(latestDispatch.skipped || []).length})
                                        </div>
                                        <div className="font-mono text-[11px] text-orange-900 max-h-28 overflow-y-auto">
                                            {(latestDispatch.skipped || []).map((s) => (
                                                <div key={s.studentId}>
                                                    #{s.rank} {s.studentId}: {s.reason}
                                                </div>
                                            ))}
                                        </div>
                                    </div>
                                </div>
                            </div>
                        ) : null}
                    </div>
                </div>

                {/* Block 4: Queue X Live Table */}
                <div className="bg-white rounded-xl border border-purple-200 shadow-2xs overflow-hidden">
                    <div className="bg-purple-800 text-white px-4 py-2.5 text-xs font-bold flex flex-wrap justify-between items-center gap-2">
                        <span>{lang === 'en' ? 'Queue X Live Ranking Table' : 'Bảng theo dõi Hàng đợi Linh động X'}</span>
                        <select
                            value={selectedSubject}
                            onChange={(e) => setSelectedSubject(e.target.value)}
                            className="bg-purple-900 text-white border border-purple-500 rounded px-2 py-1 text-xs font-mono"
                        >
                            {subjectKeys.length > 0 ? (
                                subjectKeys.map((sub) => (
                                    <option key={sub} value={sub}>
                                        {sub} ({(overview.queues[sub] || []).length})
                                    </option>
                                ))
                            ) : (
                                <option value="CS501">CS501 (0)</option>
                            )}
                        </select>
                    </div>
                    <div className="overflow-x-auto">
                        <table className="w-full text-left text-xs border-collapse">
                            <thead className="bg-purple-50 text-purple-900 font-bold text-[11px]">
                                <tr>
                                    <th className="p-2.5 border-b">#</th>
                                    <th className="p-2.5 border-b">MSSV</th>
                                    <th className="p-2.5 border-b">Persona</th>
                                    <th className="p-2.5 border-b">SeniorityScore (15 digits)</th>
                                    <th className="p-2.5 border-b">Status</th>
                                    <th className="p-2.5 border-b">Skip Reason</th>
                                </tr>
                            </thead>
                            <tbody>
                                {activeQueueList.length === 0 ? (
                                    <tr>
                                        <td colSpan={6} className="text-center py-6 text-gray-400">
                                            {lang === 'en' ? 'Queue X is currently empty' : 'Chưa có sinh viên nào trong Hàng đợi X'}
                                        </td>
                                    </tr>
                                ) : (
                                    activeQueueList.map((item) => (
                                        <tr key={item.studentId} className="border-b border-slate-100">
                                            <td className="p-2.5 font-mono font-bold">#{item.rank}</td>
                                            <td className="p-2.5 font-mono font-bold text-[#005B7F]">{item.studentId}</td>
                                            <td className="p-2.5 font-mono text-[11px]">{item.primaryPersona}</td>
                                            <td className="p-2.5 font-mono font-bold text-purple-900">{item.seniorityScore}</td>
                                            <td className="p-2.5">
                                                <span
                                                    className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                                                        item.status === 'SKIPPED_ELIGIBILITY'
                                                            ? 'bg-orange-100 text-orange-900'
                                                            : 'bg-purple-100 text-purple-900'
                                                    }`}
                                                >
                                                    {item.status}
                                                </span>
                                            </td>
                                            <td className="p-2.5 text-[11px] text-orange-800">{item.skipReason || '—'}</td>
                                        </tr>
                                    ))
                                )}
                            </tbody>
                        </table>
                    </div>
                </div>
            </div>
        </div>
    );
}
