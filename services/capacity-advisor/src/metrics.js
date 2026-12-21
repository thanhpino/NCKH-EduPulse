const httpRequestCounts = new Map();
const httpDurationSums = new Map();
const httpDurationCounts = new Map();
const studyAdvisorCounts = new Map();

function normalizeRoute(req) {
    const rawPath = (req.baseUrl || '') + (req.route?.path || req.path || '/');
    return rawPath
        .replace(/\/[0-9a-fA-F-]{8,}/g, '/:id')
        .replace(/\/\d+/g, '/:id');
}

function escapeLabel(value) {
    return String(value ?? '').replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n');
}

function metricsMiddleware(req, res, next) {
    if (req.path === '/metrics') {
        return next();
    }

    const startNs = process.hrtime.bigint();
    res.on('finish', () => {
        const durationMs = Number(process.hrtime.bigint() - startNs) / 1e6;
        const method = req.method || 'GET';
        const route = normalizeRoute(req);
        const statusCode = String(res.statusCode || 200);

        const reqKey = `${method}|${route}|${statusCode}`;
        httpRequestCounts.set(reqKey, (httpRequestCounts.get(reqKey) || 0) + 1);

        const durKey = `${method}|${route}`;
        httpDurationSums.set(durKey, (httpDurationSums.get(durKey) || 0) + durationMs);
        httpDurationCounts.set(durKey, (httpDurationCounts.get(durKey) || 0) + 1);

        if (route.startsWith('/api/study-advisor')) {
            const saKey = `${route}|${statusCode}`;
            studyAdvisorCounts.set(saKey, (studyAdvisorCounts.get(saKey) || 0) + 1);
        }
    });

    next();
}

function renderPrometheusMetrics({ dbStatus, advisorStatus } = {}) {
    const mem = process.memoryUsage();
    const s = 'capacity-advisor';
    const lines = [
        '# HELP edupulse_service_up Service availability (1 = up).',
        '# TYPE edupulse_service_up gauge',
        `edupulse_service_up{service="${s}"} 1`,
        '# HELP edupulse_uptime_seconds Process uptime in seconds.',
        '# TYPE edupulse_uptime_seconds gauge',
        `edupulse_uptime_seconds{service="${s}"} ${process.uptime().toFixed(2)}`,
        '# HELP edupulse_process_resident_memory_bytes Process RSS memory in bytes.',
        '# TYPE edupulse_process_resident_memory_bytes gauge',
        `edupulse_process_resident_memory_bytes{service="${s}"} ${mem.rss}`,
        '# HELP edupulse_process_heap_used_bytes Process V8 heap used in bytes.',
        '# TYPE edupulse_process_heap_used_bytes gauge',
        `edupulse_process_heap_used_bytes{service="${s}"} ${mem.heapUsed}`,
        '# HELP edupulse_db_connected Database connection status (1 = connected).',
        '# TYPE edupulse_db_connected gauge',
        `edupulse_db_connected{service="${s}"} ${dbStatus?.connected ? 1 : 0}`,
        '# HELP edupulse_advisor_up Capacity Advisor service availability (1 = up).',
        '# TYPE edupulse_advisor_up gauge',
        'edupulse_advisor_up 1',
        '# HELP edupulse_advisor_uptime_seconds Process uptime in seconds.',
        '# TYPE edupulse_advisor_uptime_seconds gauge',
        `edupulse_advisor_uptime_seconds ${process.uptime().toFixed(2)}`,
        '# HELP edupulse_advisor_process_resident_memory_bytes Resident set size in bytes.',
        '# TYPE edupulse_advisor_process_resident_memory_bytes gauge',
        `edupulse_advisor_process_resident_memory_bytes ${mem.rss}`,
        '# HELP edupulse_advisor_process_heap_used_bytes V8 heap used in bytes.',
        '# TYPE edupulse_advisor_process_heap_used_bytes gauge',
        `edupulse_advisor_process_heap_used_bytes ${mem.heapUsed}`,
        '# HELP edupulse_advisor_db_connected PostgreSQL connection status (1 = connected, 0 = disconnected).',
        '# TYPE edupulse_advisor_db_connected gauge',
        `edupulse_advisor_db_connected ${dbStatus?.connected ? 1 : 0}`,
        '# HELP edupulse_advisor_scheduler_running Advisor scheduler loop status (1 = running, 0 = stopped).',
        '# TYPE edupulse_advisor_scheduler_running gauge',
        `edupulse_advisor_scheduler_running ${advisorStatus?.isRunning ? 1 : 0}`,
        '# HELP edupulse_http_requests_total Total HTTP requests handled.',
        '# TYPE edupulse_http_requests_total counter',
    ];

    for (const [key, count] of httpRequestCounts.entries()) {
        const [method, route, statusCode] = key.split('|');
        lines.push(
            `edupulse_http_requests_total{service="${s}",method="${escapeLabel(method)}",route="${escapeLabel(route)}",status_code="${escapeLabel(statusCode)}"} ${count}`
        );
    }

    lines.push('# HELP edupulse_advisor_http_requests_total Total HTTP requests handled by capacity-advisor.');
    lines.push('# TYPE edupulse_advisor_http_requests_total counter');
    for (const [key, count] of httpRequestCounts.entries()) {
        const [method, route, statusCode] = key.split('|');
        lines.push(
            `edupulse_advisor_http_requests_total{method="${escapeLabel(method)}",route="${escapeLabel(route)}",status_code="${escapeLabel(statusCode)}"} ${count}`
        );
    }

    lines.push('# HELP edupulse_http_request_duration_ms_sum Total HTTP request duration in ms.');
    lines.push('# TYPE edupulse_http_request_duration_ms_sum counter');
    for (const [key, sumMs] of httpDurationSums.entries()) {
        const [method, route] = key.split('|');
        lines.push(
            `edupulse_http_request_duration_ms_sum{service="${s}",method="${escapeLabel(method)}",route="${escapeLabel(route)}"} ${sumMs.toFixed(3)}`
        );
    }

    lines.push('# HELP edupulse_http_request_duration_ms_count Total timed HTTP requests.');
    lines.push('# TYPE edupulse_http_request_duration_ms_count counter');
    for (const [key, count] of httpDurationCounts.entries()) {
        const [method, route] = key.split('|');
        lines.push(
            `edupulse_http_request_duration_ms_count{service="${s}",method="${escapeLabel(method)}",route="${escapeLabel(route)}"} ${count}`
        );
    }

    lines.push('# HELP edupulse_advisor_http_request_duration_ms_sum Total HTTP request duration in milliseconds.');
    lines.push('# TYPE edupulse_advisor_http_request_duration_ms_sum counter');
    for (const [key, sumMs] of httpDurationSums.entries()) {
        const [method, route] = key.split('|');
        lines.push(
            `edupulse_advisor_http_request_duration_ms_sum{method="${escapeLabel(method)}",route="${escapeLabel(route)}"} ${sumMs.toFixed(3)}`
        );
    }

    lines.push('# HELP edupulse_advisor_http_request_duration_ms_count Total timed HTTP requests.');
    lines.push('# TYPE edupulse_advisor_http_request_duration_ms_count counter');
    for (const [key, count] of httpDurationCounts.entries()) {
        const [method, route] = key.split('|');
        lines.push(
            `edupulse_advisor_http_request_duration_ms_count{method="${escapeLabel(method)}",route="${escapeLabel(route)}"} ${count}`
        );
    }

    lines.push('# HELP edupulse_advisor_study_advisor_requests_total Total Academic Study Advisor endpoint requests.');
    lines.push('# TYPE edupulse_advisor_study_advisor_requests_total counter');
    for (const [key, count] of studyAdvisorCounts.entries()) {
        const [route, statusCode] = key.split('|');
        lines.push(
            `edupulse_advisor_study_advisor_requests_total{route="${escapeLabel(route)}",status_code="${escapeLabel(statusCode)}"} ${count}`
        );
    }

    return `${lines.join('\n')}\n`;
}

module.exports = {
    metricsMiddleware,
    renderPrometheusMetrics,
};
