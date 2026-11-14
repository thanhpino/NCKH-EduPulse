const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const http = require('node:http');

const { loadFixtureBundle } = require('../src/modules/academic-advisor/contextAdapter');
const { generateHintChips } = require('../src/modules/academic-advisor/chipGenerator');
const { renderSummary, renderIntentReply } = require('../src/modules/academic-advisor/templateRenderer');
const { createStudyAdvisorRouter } = require('../src/modules/academic-advisor/routes');

function startTestServer() {
    const app = express();
    app.use(express.json());
    app.use('/api/study-advisor', createStudyAdvisorRouter());
    return new Promise((resolve) => {
        const server = http.createServer(app);
        server.listen(0, '127.0.0.1', () => {
            const addr = server.address();
            resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}` });
        });
    });
}

describe('Phase 2: Academic Advisor (0 LLM Chips + Template Renderer)', () => {
    it('renders greeting without LLM and prioritizes slot/retake chips for CRITICAL_DELAYED in PEAK_OPEN', () => {
        const bundle = loadFixtureBundle('52000001');
        const summary = renderSummary({ studentName: 'Nguyễn Văn A', bundle });

        assert.equal(summary.contextStatus, 'READY');
        assert.match(summary.greeting, /Xin chào Nguyễn Văn A! Mình là EduPulseBot/);
        assert.equal(summary.personaBanner.primaryPersona, 'CRITICAL_DELAYED');
        assert.equal(summary.chips[0].intentCode, 'CHECK_SLOT_AND_QUEUE_STATUS');
        assert.ok(summary.chips.some((c) => c.intentCode === 'ANALYZE_RETAKE_AND_BLOCKERS'));
        assert.ok(!summary.chips.some((c) => c.intentCode === 'OVERLOAD_AND_ACCELERATION_CHECK'));
    });

    it('shows acceleration chip for EARLY_GRADUATION and hides it for CRITICAL_DELAYED', () => {
        const earlyBundle = loadFixtureBundle('52000003');
        const earlyChips = generateHintChips(earlyBundle);
        assert.ok(earlyChips.some((c) => c.intentCode === 'OVERLOAD_AND_ACCELERATION_CHECK'));
        assert.equal(earlyChips[0].intentCode, 'ANALYZE_ROADMAP');
    });

    it('returns estimated Queue X phrasing, OLS forecast range, and valid proposedActions on overflow fixture', () => {
        const overflowBundle = loadFixtureBundle('overflow');
        const res = renderIntentReply({
            intentCode: 'CHECK_SLOT_AND_QUEUE_STATUS',
            params: { subjectCode: 'CS501' },
            bundle: overflowBundle,
        });

        assert.equal(res.source, 'DETERMINISTIC_TEMPLATE');
        assert.match(res.reply, /Ước tính tại thời điểm hiện tại/);
        assert.match(res.reply, /15-25 giây/);
        assert.ok(res.proposedActions.some((a) => a.actionType === 'JOIN_OVERFLOW_QUEUE_X' && a.courseId === 'CS501_N01'));
        assert.ok(res.proposedActions.some((a) => a.actionType === 'JOIN_FIFO_QUEUE' && a.courseId === 'CS501_N03'));
    });

    it('filters out conflicting courses and reports 6D conflicts in BUILD_COMPACT_TIMETABLE', () => {
        const conflictBundle = loadFixtureBundle('conflict');
        const res = renderIntentReply({
            intentCode: 'BUILD_COMPACT_TIMETABLE',
            bundle: conflictBundle,
        });

        assert.equal(res.proposedActions.length, 0);
        assert.match(res.reply, /trùng ca thi cuối kỳ/);
        assert.match(res.reply, /CS501_N01/);
    });

    it('handles PARTIAL missing curriculum safely by hiding roadmap chips and returning safe notice', () => {
        const partialBundle = loadFixtureBundle('partial');
        const summary = renderSummary({ studentName: 'Trần Văn B', bundle: partialBundle });

        assert.equal(summary.contextStatus, 'PARTIAL');
        assert.ok(!summary.chips.some((c) => c.intentCode === 'ANALYZE_ROADMAP'));
        assert.ok(summary.chips.some((c) => c.intentCode === 'CHECK_SLOT_AND_QUEUE_STATUS'));

        const intentRes = renderIntentReply({
            intentCode: 'ANALYZE_ROADMAP',
            bundle: partialBundle,
        });
        assert.match(intentRes.reply, /thiếu dữ liệu/);
    });

    it('serves GET /api/study-advisor/summary and POST /api/study-advisor/intent without GROQ_API_KEY', async () => {
        const prevFlag = process.env.ADVISOR_USE_FIXTURES;
        process.env.ADVISOR_USE_FIXTURES = 'true';
        const { server, baseUrl } = await startTestServer();

        try {
            const sumRes = await fetch(`${baseUrl}/api/study-advisor/summary?studentId=52000001&studentName=Minh`);
            assert.equal(sumRes.status, 200);
            const sumData = await sumRes.json();
            assert.equal(sumData.contextStatus, 'READY');
            assert.match(sumData.greeting, /Minh/);

            const intentRes = await fetch(`${baseUrl}/api/study-advisor/intent`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'x-student-id': '52000001' },
                body: JSON.stringify({ intentCode: 'ANALYZE_RETAKE_AND_BLOCKERS' }),
            });
            assert.equal(intentRes.status, 200);
            const intentData = await intentRes.json();
            assert.equal(intentData.source, 'DETERMINISTIC_TEMPLATE');
            assert.match(intentData.reply, /CS501/);

            const badRes = await fetch(`${baseUrl}/api/study-advisor/intent`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ intentCode: 'UNKNOWN_INTENT' }),
            });
            assert.equal(badRes.status, 400);
        } finally {
            server.close();
            if (prevFlag === undefined) delete process.env.ADVISOR_USE_FIXTURES;
            else process.env.ADVISOR_USE_FIXTURES = prevFlag;
        }
    });
});

