function createPromMetrics(serviceName) {
    const reqCounts = new Map();
    const durSums = new Map();
    const durCounts = new Map();

    const esc = (v) => String(v ?? '').replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n');
    const normRoute = (req) => ((req.baseUrl || '') + (req.route?.path || req.path || '/'))
        .replace(/\/[0-9a-fA-F-]{8,}/g, '/:id')
        .replace(/\/\d+/g, '/:id');

    function middleware(req, res, next) {
        if (req.path === '/metrics') return next();
        const start = process.hrtime.bigint();
        res.on('finish', () => {
            const ms = Number(process.hrtime.bigint() - start) / 1e6;
            const method = req.method || 'GET';
            const route = normRoute(req);
            const status = String(res.statusCode || 200);
            const rk = `${method}|${route}|${status}`;
            reqCounts.set(rk, (reqCounts.get(rk) || 0) + 1);
            const dk = `${method}|${route}`;
            durSums.set(dk, (durSums.get(dk) || 0) + ms);
            durCounts.set(dk, (durCounts.get(dk) || 0) + 1);
        });
        next();
    }

    function render(extraGauges = []) {
        const mem = process.memoryUsage();
        const s = esc(serviceName);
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
            '# HELP edupulse_http_requests_total Total HTTP requests handled.',
            '# TYPE edupulse_http_requests_total counter',
        ];
        for (const [k, c] of reqCounts.entries()) {
            const [method, route, status] = k.split('|');
            lines.push(`edupulse_http_requests_total{service="${s}",method="${esc(method)}",route="${esc(route)}",status_code="${esc(status)}"} ${c}`);
        }
        lines.push('# HELP edupulse_http_request_duration_ms_sum Total HTTP request duration in ms.');
        lines.push('# TYPE edupulse_http_request_duration_ms_sum counter');
        for (const [k, sum] of durSums.entries()) {
            const [method, route] = k.split('|');
            lines.push(`edupulse_http_request_duration_ms_sum{service="${s}",method="${esc(method)}",route="${esc(route)}"} ${sum.toFixed(3)}`);
        }
        lines.push('# HELP edupulse_http_request_duration_ms_count Total timed HTTP requests.');
        lines.push('# TYPE edupulse_http_request_duration_ms_count counter');
        for (const [k, c] of durCounts.entries()) {
            const [method, route] = k.split('|');
            lines.push(`edupulse_http_request_duration_ms_count{service="${s}",method="${esc(method)}",route="${esc(route)}"} ${c}`);
        }
        for (const g of extraGauges) {
            lines.push(`# HELP ${g.name} ${g.help}`);
            lines.push(`# TYPE ${g.name} gauge`);
            lines.push(`${g.name}{service="${s}"} ${Number(g.value) || 0}`);
        }
        return `${lines.join('\n')}\n`;
    }

    return { middleware, render };
}

module.exports = { createPromMetrics };
