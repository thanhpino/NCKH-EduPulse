const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const express = require('express');

const { loadFixtureBundle } = require('../src/modules/academic-advisor/contextAdapter');
const { maskPiiForLlm, buildSanitizedStaticSummary, rehydrateReply } = require('../src/modules/academic-advisor/piiMasker');
const { validateProposedActions } = require('../src/modules/academic-advisor/outputValidator');
const { TOOL_DEFINITIONS, createToolExecutor } = require('../src/modules/academic-advisor/tools');
const { createGroqAdvisorClient } = require('../src/modules/academic-advisor/groqClient');
const { createStudyAdvisorRouter } = require('../src/modules/academic-advisor/routes');

function startMockGroqServer(handler) {
    return new Promise((resolve) => {
        const server = http.createServer(async (req, res) => {
            let body = '';
            for await (const chunk of req) body += chunk;
            const parsedBody = body ? JSON.parse(body) : null;
            handler(req, parsedBody, res);
        });
        server.listen(0, '127.0.0.1', () => {
            const addr = server.address();
            resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}` });
        });
    });
}

describe('Phase 4: Groq Inference + 3 Read-Only Tools + PII Masking + Circuit Breaker', () => {
    it('masks PII before LLM and rehydrates display name on final reply', () => {
        const masked = maskPiiForLlm('Tôi là Nguyễn Văn A, MSSV 52000001, email a@uni.edu.vn, sđt 0901234567', {
            studentId: '52000001',
            studentName: 'Nguyễn Văn A',
            pseudonymId: 'STU_SESSION_8f2a',
        });

        assert.ok(!masked.includes('52000001'));
        assert.ok(!masked.includes('Nguyễn Văn A'));
        assert.ok(!masked.includes('a@uni.edu.vn'));
        assert.ok(!masked.includes('0901234567'));
        assert.match(masked, /STU_SESSION_8f2a/);

        const restored = rehydrateReply('Chào STU_SESSION_8f2a, bạn nên ưu tiên CS501.', {
            studentName: 'Nguyễn Văn A',
            pseudonymId: 'STU_SESSION_8f2a',
        });
        assert.equal(restored, 'Chào Nguyễn Văn A, bạn nên ưu tiên CS501.');

        const bundle = loadFixtureBundle('52000001');
        const summary = buildSanitizedStaticSummary(bundle.staticContext);
        assert.equal(summary.pseudonymId, 'STU_SESSION_8f2a');
        assert.ok(Array.isArray(summary.mustTakeCourses));
    });

    it('strips hallucinated courseIds, conflicting courses, and invalid actionTypes in outputValidator', () => {
        const conflictBundle = loadFixtureBundle('conflict');
        const openBundle = loadFixtureBundle('52000001');

        const cleanedConflict = validateProposedActions(
            [
                { actionType: 'JOIN_FIFO_QUEUE', courseId: 'CS999_N01', label: 'Môn ảo' },
                { actionType: 'JOIN_FIFO_QUEUE', courseId: 'CS501_N01', label: 'Môn trùng ca thi' },
                { actionType: 'DROP_DATABASE', courseId: 'SE402_N01', label: 'Lệnh bậy' },
            ],
            conflictBundle
        );
        assert.equal(cleanedConflict.length, 0);

        const cleanedValid = validateProposedActions(
            [{ actionType: 'JOIN_FIFO_QUEUE', courseId: 'CS501_N02', label: 'Vào hàng đợi CS501_N02' }],
            openBundle
        );
        assert.equal(cleanedValid.length, 1);
        assert.equal(cleanedValid[0].courseId, 'CS501_N02');
        assert.equal(cleanedValid[0].subjectCode, 'CS501');
    });

    it('exposes 3 strictly read-only tools with zero studentId parameter', async () => {
        assert.equal(TOOL_DEFINITIONS.length, 3);
        for (const tool of TOOL_DEFINITIONS) {
            const props = tool.function.parameters.properties || {};
            assert.equal(props.studentId, undefined, 'Tool schema must not expose studentId to LLM');
        }

        const bundle = loadFixtureBundle('overflow');
        const executor = createToolExecutor({ bundle });

        const liveRes = await executor.executeTool('get_live_course_and_slope', { subjectCode: 'CS501' });
        assert.equal(liveRes.groups.length, 3);
        assert.ok(liveRes.groups.some((g) => g.forecast && g.forecast.enabled));

        const queueRes = await executor.executeTool('get_my_queue_status', { subjectCode: 'CS501' });
        assert.equal(queueRes.queueStatus[0].estimatedQueueXRank, 1);

        const simRes = await executor.executeTool('simulate_clean_timetable', {
            candidateSubjectCodes: ['CS501'],
        });
        assert.equal(simRes.feasible.length, 3);
    });

    it('executes Groq tool-calling roundtrip without leaking PII and validates proposedActions', async () => {
        const bundle = loadFixtureBundle('52000001');
        const observedBodies = [];
        let callCount = 0;

        const { server, baseUrl } = await startMockGroqServer((req, body, res) => {
            if (req.url === '/models') {
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ data: [{ id: 'llama-3.3-70b-versatile' }] }));
                return;
            }
            observedBodies.push(JSON.stringify(body));
            callCount += 1;

            res.writeHead(200, { 'Content-Type': 'application/json' });
            if (callCount === 1) {
                res.end(
                    JSON.stringify({
                        choices: [
                            {
                                message: {
                                    role: 'assistant',
                                    content: null,
                                    tool_calls: [
                                        {
                                            id: 'call_1',
                                            type: 'function',
                                            function: {
                                                name: 'get_live_course_and_slope',
                                                arguments: JSON.stringify({ subjectCode: 'CS501' }),
                                            },
                                        },
                                    ],
                                },
                            },
                        ],
                    })
                );
                return;
            }

            res.end(
                JSON.stringify({
                    usage: { completion_tokens: 45 },
                    choices: [
                        {
                            message: {
                                role: 'assistant',
                                content: JSON.stringify({
                                    reply: 'Chào STU_SESSION_8f2a, CS501_N02 còn chỗ và không trùng lịch.',
                                    proposedActions: [
                                        {
                                            actionType: 'JOIN_FIFO_QUEUE',
                                            courseId: 'CS501_N02',
                                            label: 'Vào hàng đợi CS501_N02',
                                        },
                                        {
                                            actionType: 'JOIN_FIFO_QUEUE',
                                            courseId: 'CS999_FAKE',
                                            label: 'Môn ảo bị loại',
                                        },
                                    ],
                                }),
                            },
                        },
                    ],
                })
            );
        });

        try {
            const client = createGroqAdvisorClient({
                apiKey: 'gsk_test_mock_key',
                baseUrl,
                model: 'llama-3.3-70b-versatile',
            });

            const verifyRes = await client.verifyGroqModels();
            assert.equal(verifyRes.verified, true);
            assert.equal(verifyRes.activeModel, 'llama-3.3-70b-versatile');

            const chatRes = await client.handleInScopeChat({
                studentId: '52000001',
                studentName: 'Nguyễn Văn A',
                message: 'Tôi là Nguyễn Văn A MSSV 52000001, môn CS501 còn chỗ không?',
                bundle,
                chips: [],
            });

            assert.equal(chatRes.isFallback, false);
            assert.match(chatRes.reply, /Nguyễn Văn A/);
            assert.ok(!chatRes.reply.includes('STU_SESSION_8f2a'));
            assert.equal(chatRes.proposedActions.length, 1);
            assert.equal(chatRes.proposedActions[0].courseId, 'CS501_N02');

            // Ensure raw PII never left the server
            for (const rawPayload of observedBodies) {
                assert.ok(!rawPayload.includes('52000001'));
                assert.ok(!rawPayload.includes('Nguyễn Văn A'));
            }
        } finally {
            server.close();
        }
    });

    it('opens Circuit Breaker after consecutive 429 errors and falls back to Deterministic Template', async () => {
        const bundle = loadFixtureBundle('52000001');
        let hitCount = 0;

        const { server, baseUrl } = await startMockGroqServer((req, body, res) => {
            hitCount += 1;
            res.writeHead(429, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: { message: 'Rate limit exceeded' } }));
        });

        try {
            const client = createGroqAdvisorClient({
                apiKey: 'gsk_test_mock_key',
                baseUrl,
                failureThreshold: 3,
                cooldownMs: 30000,
            });

            for (let i = 0; i < 3; i++) {
                const res = await client.handleInScopeChat({
                    studentId: '52000001',
                    studentName: 'Minh',
                    message: `Môn CS501 còn chỗ không lần ${i}?`,
                    bundle,
                    chips: [],
                });
                assert.equal(res.isFallback, true);
                assert.match(res.reply, /CS501/);
            }

            assert.equal(client.getCircuitStatus().open, true);
            const hitsBeforeOpenCall = hitCount;

            // 4th call must NOT hit Groq server while circuit is open
            const fourthRes = await client.handleInScopeChat({
                studentId: '52000001',
                studentName: 'Minh',
                message: 'Môn CS501 còn chỗ không lần 4?',
                bundle,
                chips: [],
            });
            assert.equal(fourthRes.isFallback, true);
            assert.equal(hitCount, hitsBeforeOpenCall);
        } finally {
            server.close();
        }
    });

    it('falls back cleanly via POST /api/study-advisor/chat when GROQ_API_KEY is empty', async () => {
        const prevFlag = process.env.ADVISOR_USE_FIXTURES;
        process.env.ADVISOR_USE_FIXTURES = 'true';

        const app = express();
        app.use(express.json());
        app.use(
            '/api/study-advisor',
            createStudyAdvisorRouter({
                groqOptions: { apiKey: '' },
            })
        );

        const server = await new Promise((resolve) => {
            const s = http.createServer(app);
            s.listen(0, '127.0.0.1', () => resolve(s));
        });
        const baseUrl = `http://127.0.0.1:${server.address().port}`;

        try {
            const res = await fetch(`${baseUrl}/api/study-advisor/chat`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'x-student-id': '52000001' },
                body: JSON.stringify({ message: 'Môn CS501 còn chỗ không?', fixture: '05_live_course_full_overflow.json' }),
            });
            assert.equal(res.status, 200);
            const data = await res.json();
            assert.equal(data.intentCategory, 'IN_SCOPE_ACADEMIC');
            assert.equal(data.isFallback, true);
            assert.match(data.reply, /CS501/);
        } finally {
            server.close();
            if (prevFlag === undefined) delete process.env.ADVISOR_USE_FIXTURES;
            else process.env.ADVISOR_USE_FIXTURES = prevFlag;
        }
    });
});

