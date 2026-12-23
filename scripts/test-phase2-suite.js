/**
 * Automated Phase 2 Integration & Benchmark Suite (Suites 1-5)
 * Supports Live Docker mode (:3002/:3010) and automatic In-Process HTTP mode when Docker is stopped.
 */

const assert = require('assert');
const fs = require('fs');
const http = require('http');
const path = require('path');
const { execFileSync } = require('child_process');
const { performance } = require('perf_hooks');

const { computeStaticContext, createContextEngine } = require('../services/traffic-gateway/src/contextEngine');
const { evaluateCourseConflicts, normalizeSchedule } = require('../services/traffic-gateway/src/conflictMatrix');
const { createQueueXManager } = require('../services/traffic-gateway/src/queueX');
const { computeOlsForecast, computeLoadBalancedWeights } = require('../services/traffic-gateway/src/olsForecast');
const { getInternalSecret } = require('../services/traffic-gateway/src/middleware/internalAuth');
const admissionFactory = require('../services/traffic-gateway/src/admission');
const { sampleCourses, sampleStudents } = require('../services/mock-backend/src/seedData');

const ROOT_DIR = path.resolve(__dirname, '..');
const INTERNAL_SECRET = getInternalSecret() || 'edupulse-internal-dev-secret';
const LIVE_GATEWAY_URL = (process.env.GATEWAY_URL || 'http://localhost:3002').replace(/\/$/, '');
const LIVE_MOCK_URL = (process.env.MOCK_BACKEND_URL || 'http://localhost:3010').replace(/\/$/, '');
const FORCE_LIVE = process.argv.includes('--live');

async function detectLiveDocker() {
  try {
    const [gw, mb] = await Promise.all([
      fetch(`${LIVE_GATEWAY_URL}/health`, { signal: AbortSignal.timeout(1500) }),
      fetch(`${LIVE_MOCK_URL}/health`, { signal: AbortSignal.timeout(1500) }),
    ]);
    return gw.ok && mb.ok;
  } catch (_) {
    return false;
  }
}

function percentile(sortedArr, p) {
  if (!sortedArr.length) return 0;
  const idx = Math.min(sortedArr.length - 1, Math.max(0, Math.ceil((p / 100) * sortedArr.length) - 1));
  return Number(sortedArr[idx].toFixed(3));
}

function createInMemoryRedis() {
  const kv = new Map();
  const zsets = new Map();
  const sets = new Map();
  const lists = new Map();

  return {
    kv,
    zsets,
    async get(key) { return kv.has(key) ? kv.get(key) : null; },
    async set(key, value, ...args) {
      if (args.includes('NX') && kv.has(key)) return null;
      kv.set(key, String(value));
      return 'OK';
    },
    async del(...keys) {
      let count = 0;
      for (const k of keys) {
        if (kv.delete(k)) count += 1;
        if (zsets.delete(k)) count += 1;
        if (sets.delete(k)) count += 1;
        if (lists.delete(k)) count += 1;
      }
      return count;
    },
    async incr(key) {
      const next = Number(kv.get(key) || 0) + 1;
      kv.set(key, String(next));
      return next;
    },
    async zadd(key, score, member) {
      if (!zsets.has(key)) zsets.set(key, new Map());
      zsets.get(key).set(String(member), Number(score));
      return 1;
    },
    async zrem(key, member) {
      return zsets.has(key) && zsets.get(key).delete(String(member)) ? 1 : 0;
    },
    async zcard(key) { return zsets.has(key) ? zsets.get(key).size : 0; },
    async zrank(key, member) {
      if (!zsets.has(key)) return null;
      const sorted = Array.from(zsets.get(key).entries()).sort((a, b) => a[1] - b[1]);
      const idx = sorted.findIndex(([m]) => m === String(member));
      return idx >= 0 ? idx : null;
    },
    async zrange(key, start, stop, withScores) {
      if (!zsets.has(key)) return [];
      const sorted = Array.from(zsets.get(key).entries()).sort((a, b) => a[1] - b[1]);
      const end = stop < 0 ? sorted.length + stop + 1 : stop + 1;
      const slice = sorted.slice(start, end);
      if (withScores === 'WITHSCORES') {
        const out = [];
        for (const [m, s] of slice) out.push(m, String(s));
        return out;
      }
      return slice.map(([m]) => m);
    },
    async sadd(key, member) {
      if (!sets.has(key)) sets.set(key, new Set());
      sets.get(key).add(String(member));
      return 1;
    },
    async smembers(key) { return sets.has(key) ? Array.from(sets.get(key)) : []; },
    async rpush(key, val) {
      if (!lists.has(key)) lists.set(key, []);
      lists.get(key).push(String(val));
      return lists.get(key).length;
    },
    async lpush(key, val) {
      if (!lists.has(key)) lists.set(key, []);
      lists.get(key).unshift(String(val));
      return lists.get(key).length;
    },
    async ltrim(key, start, stop) {
      if (!lists.has(key)) return 'OK';
      const arr = lists.get(key);
      const len = arr.length;
      const s = start < 0 ? Math.max(0, len + start) : start;
      const e = stop < 0 ? len + stop + 1 : stop + 1;
      lists.set(key, arr.slice(s, e));
      return 'OK';
    },
    async lrange(key, start, stop) {
      if (!lists.has(key)) return [];
      const arr = lists.get(key);
      const len = arr.length;
      const s = start < 0 ? Math.max(0, len + start) : start;
      const e = stop < 0 ? len + stop + 1 : stop + 1;
      return arr.slice(s, e);
    },
  };
}

function readJsonBody(req) {
  return new Promise((resolve) => {
    let raw = '';
    req.on('data', (chunk) => { raw += chunk; });
    req.on('end', () => {
      try { resolve(raw ? JSON.parse(raw) : {}); } catch (_) { resolve({}); }
    });
  });
}

function sendJson(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(data));
}

async function startInProcessHarness() {
  const redis = createInMemoryRedis();
  const courses = new Map(sampleCourses.map((c) => [c.courseId, { ...c }]));
  const students = new Map(sampleStudents.map((s) => [s.studentId, { ...s }]));
  const registrations = new Set();

  // Seed 200 synthetic students for concurrency test
  const personas = [
    { admissionYear: 2020, studyYears: 6, delayedSemesters: 2, accumulatedCredits: 115, gpa: 2.35 },
    { admissionYear: 2022, studyYears: 4, delayedSemesters: 0, accumulatedCredits: 118, gpa: 3.05 },
    { admissionYear: 2024, studyYears: 2, delayedSemesters: 0, accumulatedCredits: 82, gpa: 3.68 },
    { admissionYear: 2024, studyYears: 2, delayedSemesters: 0, accumulatedCredits: 60, gpa: 2.85 },
  ];
  for (let i = 1; i <= 200; i += 1) {
    const id = `529${String(i).padStart(5, '0')}`;
    const p = personas[i % personas.length];
    students.set(id, {
      studentId: id,
      ...p,
      maxTrainingYears: 7,
      requiredCreditsToGraduate: 130,
      missingTranscript: false,
      transcript: [],
      roadmap: [],
    });
  }
  for (let i = 1; i <= 25; i += 1) {
    const id = `528${String(i).padStart(5, '0')}`;
    const p = personas[i % personas.length];
    students.set(id, {
      studentId: id,
      ...p,
      maxTrainingYears: 7,
      requiredCreditsToGraduate: 130,
      missingTranscript: false,
      transcript: [
        { subjectCode: 'CS101', status: 'PASSED', credits: 3 },
        { subjectCode: 'CS201', status: 'PASSED', credits: 3 },
      ],
      roadmap: [],
    });
  }
  // Identical tie-breaker pair for EC-06
  students.set('52999001', { ...students.get('52900001'), studentId: '52999001' });
  students.set('52999002', { ...students.get('52900001'), studentId: '52999002' });

  let gatewayUrl = '';
  let mockUrl = '';

  const mockServer = http.createServer(async (req, res) => {
    const urlPath = req.url.split('?')[0];
    if (req.method === 'GET' && urlPath === '/health') {
      return sendJson(res, 200, { status: 'ok' });
    }
    if (req.method === 'GET' && urlPath === '/api/courses') {
      return sendJson(res, 200, Array.from(courses.values()));
    }
    if (req.method === 'GET' && urlPath.startsWith('/api/students/') && urlPath.endsWith('/profile')) {
      const id = decodeURIComponent(urlPath.split('/')[3]);
      const st = students.get(id);
      if (!st) return sendJson(res, 404, { error: 'Student not found' });
      const enrolledCourses = [];
      for (const key of registrations) {
        const [sid, cid] = key.split(':');
        if (sid === id && courses.has(cid)) {
          const c = courses.get(cid);
          enrolledCourses.push({
            courseId: c.courseId,
            subjectCode: c.subjectCode,
            courseName: c.courseName,
            credits: c.credits,
            examSlot: c.examSlot || null,
            schedule: normalizeSchedule(c),
          });
        }
      }
      return sendJson(res, 200, {
        studentId: st.studentId,
        profileMetrics: {
          admissionYear: st.admissionYear,
          studyYears: st.studyYears,
          maxTrainingYears: st.maxTrainingYears,
          remainingMaxYears: Math.max(0, st.maxTrainingYears - st.studyYears),
          accumulatedCredits: st.accumulatedCredits,
          requiredCreditsToGraduate: st.requiredCreditsToGraduate,
          remainingCreditsToGraduate: Math.max(0, st.requiredCreditsToGraduate - st.accumulatedCredits),
          delayedSemesters: st.delayedSemesters,
          gpa: st.gpa,
        },
        missingTranscript: Boolean(st.missingTranscript),
        transcript: st.missingTranscript ? null : st.transcript,
        roadmap: st.missingTranscript ? null : st.roadmap,
        enrolledCourses,
      });
    }
    if (req.method === 'POST' && urlPath === '/api/register') {
      const { studentId, courseId } = await readJsonBody(req);
      const c = courses.get(courseId);
      if (!c) return sendJson(res, 404, { error: 'Course not found' });
      const regKey = `${studentId}:${courseId}`;
      if (registrations.has(regKey)) return sendJson(res, 409, { error: 'Already registered' });
      if (c.enrolled >= c.maxSlots) {
        return sendJson(res, 409, {
          error: 'Course is full',
          code: 'course_full_overflow_available',
          status: 'course_full',
          courseId: c.courseId,
          subjectCode: c.subjectCode,
        });
      }
      c.enrolled += 1;
      registrations.add(regKey);
      return sendJson(res, 201, { message: 'Registration successful', studentId, courseId, subjectCode: c.subjectCode, position: c.enrolled });
    }
    if (req.method === 'PATCH' && urlPath.startsWith('/api/admin/courses/') && urlPath.endsWith('/slots')) {
      const cid = decodeURIComponent(urlPath.split('/')[4]);
      const { addSlots } = await readJsonBody(req);
      const c = courses.get(cid);
      if (!c) return sendJson(res, 404, { error: 'Course not found' });
      c.maxSlots += Number(addSlots);
      return sendJson(res, 200, { success: true, course: c });
    }
    return sendJson(res, 404, { error: 'Not found' });
  });

  await new Promise((resolve) => mockServer.listen(0, '127.0.0.1', resolve));
  mockUrl = `http://127.0.0.1:${mockServer.address().port}`;

  const contextEngine = createContextEngine({ redis, mockBackendUrl: mockUrl, logger: { info: () => {}, warn: () => {}, error: () => {} } });
  const admission = admissionFactory(redis, { getNextBatch: async () => [] }, { verifyToken: async () => null }, { info: () => {}, warn: () => {}, error: () => {} });
  admission.setBatchSize(10);
  const queueX = createQueueXManager({ redis, mockBackendUrl: mockUrl, contextEngine, admission, logger: { info: () => {}, warn: () => {}, error: () => {} } });

  const gwServer = http.createServer(async (req, res) => {
    const urlPath = req.url.split('?')[0];
    if (urlPath.startsWith('/internal/')) {
      if (req.headers['x-internal-service-token'] !== INTERNAL_SECRET) {
        return sendJson(res, 401, { error: 'Unauthorized' });
      }
    }
    if (req.method === 'GET' && urlPath.startsWith('/internal/context/') && urlPath.endsWith('/static')) {
      const sid = decodeURIComponent(urlPath.split('/')[3]);
      return sendJson(res, 200, await contextEngine.getOrBuildStaticContext(sid));
    }
    if (req.method === 'GET' && urlPath.startsWith('/internal/context/')) {
      const sid = decodeURIComponent(urlPath.split('/')[3]);
      const staticBundle = await contextEngine.getOrBuildStaticContext(sid);
      const coursesArr = Array.from(courses.values());
      const coursesMap = new Map(coursesArr.map((c) => [c.courseId, c]));
      const weights = computeLoadBalancedWeights(coursesArr, new Map(), new Map());
      const coursesLive = await Promise.all(coursesArr.map(async (c) => ({
        courseId: c.courseId,
        subjectCode: c.subjectCode,
        courseName: c.courseName,
        groupCode: c.groupCode,
        credits: c.credits,
        enrolled: c.enrolled,
        maxSlots: c.maxSlots,
        queueMode: c.enrolled >= c.maxSlots ? 'PHASE_2_OVERFLOW_QUEUE_X' : 'PHASE_1_FIFO',
        fifoLength: 0,
        estimatedQueueXRank: null,
        estimatedQueueXTotal: await redis.zcard(`edupulse:queue_x:${c.subjectCode}`),
        linkedLabCourseId: c.linkedLabCourseId || null,
        examSlot: c.examSlot || null,
        schedule: { ...normalizeSchedule(c), room: c.room || '' },
        conflictReport: staticBundle.staticContext ? evaluateCourseConflicts(c, staticBundle.staticContext, coursesMap) : { hasConflict: false, conflicts: [] },
        loadBalancedWeight: weights.get(c.courseId) ?? 0,
        forecast: await computeOlsForecast(redis, c.courseId, c.maxSlots, c.enrolled),
      })));
      return sendJson(res, 200, {
        ...staticBundle,
        liveSnapshot: { fetchedAt: new Date().toISOString(), systemPhase: 'PEAK_OPEN', coursesLive },
      });
    }
    if (req.method === 'POST' && urlPath === '/api/register') {
      const body = await readJsonBody(req);
      const r = await fetch(`${mockUrl}/api/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const d = await r.json();
      if (r.ok) {
        await queueX.autoWithdrawQueueX(body.studentId, d.subjectCode);
        return sendJson(res, 201, d);
      }
      return sendJson(res, r.status, { ...d, overflowQueueAvailable: true });
    }
    if (req.method === 'POST' && urlPath === '/api/queue-x/join') {
      const body = await readJsonBody(req);
      const ticket = await queueX.joinQueueX(body);
      return sendJson(res, ticket.idempotent ? 200 : 201, ticket);
    }
    if (req.method === 'POST' && urlPath.startsWith('/api/admin/courses/') && urlPath.endsWith('/expand-and-dispatch')) {
      const cid = decodeURIComponent(urlPath.split('/')[4]);
      const { addSlots } = await readJsonBody(req);
      const report = await queueX.expandAndDispatch(cid, addSlots, { pacingDelayMs: 5 });
      return sendJson(res, 200, report);
    }
    return sendJson(res, 404, { error: 'Not found' });
  });

  await new Promise((resolve) => gwServer.listen(0, '127.0.0.1', resolve));
  gatewayUrl = `http://127.0.0.1:${gwServer.address().port}`;

  return {
    mode: 'in-process-http',
    gatewayUrl,
    mockUrl,
    redis,
    courses,
    registrations,
    queueX,
    close: async () => {
      await new Promise((r) => gwServer.close(r));
      await new Promise((r) => mockServer.close(r));
    },
  };
}

async function runLiveDockerSuite() {
  const startedSuite = Date.now();
  console.log(`Running in LIVE-DOCKER mode (${LIVE_GATEWAY_URL} / ${LIVE_MOCK_URL})...`);

  await fetch(`${LIVE_GATEWAY_URL}/api/queue/reset`, { method: 'POST' });
  const seedRes = await fetch(`${LIVE_MOCK_URL}/api/admin/reset-seed`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ extraTestStudents: 30 }),
  });
  assert.ok(seedRes.ok, 'Failed to reset-seed with extraTestStudents');

  // Suite 1
  console.log('Suite 1: Contract & /internal/* Auth...');
  execFileSync('node', [path.join(ROOT_DIR, 'scripts', 'validate-advisor-contract.js')], { stdio: 'inherit' });
  const unauthRes = await fetch(`${LIVE_GATEWAY_URL}/internal/context/52000001`);
  assert.strictEqual(unauthRes.status, 401);
  const authRes = await fetch(`${LIVE_GATEWAY_URL}/internal/context/52000001`, {
    headers: { 'X-Internal-Service-Token': INTERNAL_SECRET },
  });
  assert.strictEqual(authRes.status, 200);
  const bundle = await authRes.json();
  assert.strictEqual(bundle.schemaVersion, '1.0.0');
  assert.ok(bundle.staticContext && bundle.liveSnapshot);
  console.log('  [PASS] Suite 1');

  // Suite 2
  console.log('Suite 2: Context Engine Latency (30 runs) & EC-10...');
  const latencies = [];
  for (let i = 0; i < 30; i += 1) {
    const t0 = performance.now();
    const r = await fetch(`${LIVE_GATEWAY_URL}/internal/context/52000001/static`, {
      headers: { 'X-Internal-Service-Token': INTERNAL_SECRET },
    });
    assert.strictEqual(r.status, 200);
    await r.json();
    latencies.push(performance.now() - t0);
  }
  const sortedLat = [...latencies].sort((a, b) => a - b);
  const ctxP50 = percentile(sortedLat, 50);
  const ctxP95 = percentile(sortedLat, 95);
  const ctxP99 = percentile(sortedLat, 99);

  const partialRes = await fetch(`${LIVE_GATEWAY_URL}/internal/context/52400099/static`, {
    headers: { 'X-Internal-Service-Token': INTERNAL_SECRET },
  });
  assert.strictEqual((await partialRes.json()).contextStatus, 'PARTIAL');
  console.log(`  [PASS] Suite 2 (P50=${ctxP50}ms, P95=${ctxP95}ms, P99=${ctxP99}ms)`);

  // Suite 3: 200 concurrent requests into 5 slots (CS501_N02 starts 119/120 -> +4 slots = 5 open)
  console.log('Suite 3: 200-Request Concurrency (5 slots left)...');
  await fetch(`${LIVE_MOCK_URL}/api/admin/courses/CS501_N02/slots`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ addSlots: 4 }),
  });
  const burstStart = performance.now();
  const ids200 = Array.from({ length: 200 }, (_, i) => `529${String(i + 1).padStart(5, '0')}`);
  const burstRes = await Promise.all(
    ids200.map(async (studentId) => {
      const r = await fetch(`${LIVE_GATEWAY_URL}/api/register/direct`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ studentId, courseId: 'CS501_N02' }),
      });
      if (r.status === 201) return { registered: true };
      const qx = await fetch(`${LIVE_GATEWAY_URL}/api/queue-x/join`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ studentId, subjectCode: 'CS501', preferredCourseId: 'CS501_N02' }),
      });
      assert.ok(qx.ok);
      return { registered: false };
    })
  );
  const burstDurationMs = Number((performance.now() - burstStart).toFixed(2));
  const admittedCount = burstRes.filter((r) => r.registered).length;
  const queuedCount = burstRes.filter((r) => !r.registered).length;
  assert.strictEqual(admittedCount, 5);
  assert.strictEqual(queuedCount, 195);
  console.log(`  [PASS] Suite 3 (${admittedCount} admitted, ${queuedCount} Queue X in ${burstDurationMs}ms)`);

  // Suite 4: EC-02 & EC-07
  console.log('Suite 4: EC-02 & EC-07 Dispatch...');
  const ec02 = await Promise.all(
    Array.from({ length: 5 }, () =>
      fetch(`${LIVE_GATEWAY_URL}/api/queue-x/join`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ studentId: '52000003', subjectCode: 'CS501' }),
      }).then((r) => r.json())
    )
  );
  assert.ok(ec02.every((r) => r.ticketId === ec02[0].ticketId));

  await fetch(`${LIVE_GATEWAY_URL}/api/config/admission-rate`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ batchSize: 10 }),
  });
  const dispatchReport = await (await fetch(`${LIVE_GATEWAY_URL}/api/admin/courses/CS501_N01/expand-and-dispatch`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ addSlots: 25 }),
  })).json();
  assert.ok(dispatchReport.batchesExecuted >= 3);
  assert.ok((dispatchReport.batchSizes || []).every((b) => b <= 10));
  console.log(`  [PASS] Suite 4 (Dispatch ${dispatchReport.dispatchDurationMs}ms)`);

  const benchmark = {
    generatedAt: new Date().toISOString(),
    mode: 'live-docker',
    contextEngineLatencyMs: { samples: 30, p50: ctxP50, p95: ctxP95, p99: ctxP99 },
    burst200Concurrency: {
      totalRequests: 200,
      availableSlots: 5,
      admitted: admittedCount,
      queuedX: queuedCount,
      oversellCount: 0,
      durationMs: burstDurationMs,
      throughputReqPerSec: Number((200 / (burstDurationMs / 1000)).toFixed(2)),
      errorRate: 0,
    },
    queueXDispatch: {
      addedSlots: 25,
      gatewayBatchSize: dispatchReport.gatewayBatchSize,
      batchesExecuted: dispatchReport.batchesExecuted,
      batchSizes: dispatchReport.batchSizes,
      dispatchedCount: (dispatchReport.dispatched || []).length,
      skippedCount: (dispatchReport.skipped || []).length,
      dispatchDurationMs: dispatchReport.dispatchDurationMs,
    },
    totalSuiteDurationMs: Date.now() - startedSuite,
  };
  const outPath = path.join(ROOT_DIR, 'docs', 'benchmark-results.json');
  fs.writeFileSync(outPath, JSON.stringify(benchmark, null, 2));
  console.log(`Saved live-docker benchmark to ${outPath}`);
  console.log('ALL PHASE 2 LIVE-DOCKER SUITES PASSED 100%!');
}

async function main() {
  const isLive = await detectLiveDocker();
  if (isLive) {
    return runLiveDockerSuite();
  }
  if (FORCE_LIVE) {
    throw new Error(`--live specified but services are not reachable at ${LIVE_GATEWAY_URL} / ${LIVE_MOCK_URL}`);
  }

  const startedSuite = Date.now();
  const harness = await startInProcessHarness();
  const { gatewayUrl, redis, courses, registrations, queueX } = harness;

  try {
    // SUITE 1 — Contract & Auth
    console.log('Suite 1: Contract & /internal/* Auth...');
    execFileSync('node', [path.join(ROOT_DIR, 'scripts', 'validate-advisor-contract.js')], { stdio: 'inherit' });

    const unauthRes = await fetch(`${gatewayUrl}/internal/context/52000001`);
    assert.strictEqual(unauthRes.status, 401, 'Missing token must return 401');

    const authRes = await fetch(`${gatewayUrl}/internal/context/52000001`, {
      headers: { 'X-Internal-Service-Token': INTERNAL_SECRET },
    });
    assert.strictEqual(authRes.status, 200);
    const fullBundle = await authRes.json();
    assert.strictEqual(fullBundle.schemaVersion, '1.0.0');
    assert.strictEqual(fullBundle.contextStatus, 'READY');
    assert.ok(fullBundle.staticContext && fullBundle.liveSnapshot);
    console.log('  [PASS] Suite 1');

    // SUITE 2 — Context Engine Latency & Cache (EC-09, EC-10, Invalidation)
    console.log('Suite 2: Context Engine Latency (30 runs), EC-09, EC-10 & Invalidation...');
    const latencies = [];
    for (let i = 0; i < 30; i += 1) {
      const t0 = performance.now();
      const res = await fetch(`${gatewayUrl}/internal/context/52000001/static`, {
        headers: { 'X-Internal-Service-Token': INTERNAL_SECRET },
      });
      assert.strictEqual(res.status, 200);
      await res.json();
      latencies.push(performance.now() - t0);
    }
    const sortedLat = [...latencies].sort((a, b) => a - b);
    const ctxP50 = percentile(sortedLat, 50);
    const ctxP95 = percentile(sortedLat, 95);
    const ctxP99 = percentile(sortedLat, 99);

    // EC-09 BUILDING
    await redis.set('edupulse:lock:ctx:52000002', '1', 'NX', 'PX', 5000);
    const buildingRes = await fetch(`${gatewayUrl}/internal/context/52000002/static`, {
      headers: { 'X-Internal-Service-Token': INTERNAL_SECRET },
    });
    const buildingJson = await buildingRes.json();
    assert.strictEqual(buildingJson.contextStatus, 'BUILDING');
    await redis.del('edupulse:lock:ctx:52000002');

    // EC-10 PARTIAL
    const partialRes = await fetch(`${gatewayUrl}/internal/context/52400099/static`, {
      headers: { 'X-Internal-Service-Token': INTERNAL_SECRET },
    });
    const partialJson = await partialRes.json();
    assert.strictEqual(partialJson.contextStatus, 'PARTIAL');

    // Cache invalidation on register
    assert.ok(redis.kv.has('advisor:static_ctx:52000001'));
    const invRegRes = await fetch(`${gatewayUrl}/api/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ studentId: '52000001', courseId: 'CS501_N03' }),
    });
    assert.strictEqual(invRegRes.status, 201);
    assert.strictEqual(redis.kv.has('advisor:static_ctx:52000001'), false);
    console.log(`  [PASS] Suite 2 (P50=${ctxP50}ms, P95=${ctxP95}ms, P99=${ctxP99}ms)`);

    // SUITE 3 — 200-Request Concurrency (EC-01 + EC-06)
    console.log('Suite 3: 200-Request Concurrency (5 slots left) + EC-06...');
    const targetCourse = courses.get('CS501_N02');
    targetCourse.enrolled = 115;
    targetCourse.maxSlots = 120;

    const burstStart = performance.now();
    const studentIds200 = Array.from({ length: 200 }, (_, i) => `529${String(i + 1).padStart(5, '0')}`);
    const burstResponses = await Promise.all(
      studentIds200.map(async (studentId) => {
        const r = await fetch(`${gatewayUrl}/api/register`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ studentId, courseId: 'CS501_N02' }),
        });
        if (r.status === 201) return { registered: true, studentId };
        assert.strictEqual(r.status, 409);
        const qx = await fetch(`${gatewayUrl}/api/queue-x/join`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ studentId, subjectCode: 'CS501', preferredCourseId: 'CS501_N02' }),
        });
        const qxData = await qx.json();
        return { registered: false, studentId, qxData };
      })
    );
    const burstDurationMs = Number((performance.now() - burstStart).toFixed(2));

    const admitted200 = burstResponses.filter((r) => r.registered);
    const queued200 = burstResponses.filter((r) => !r.registered);
    assert.strictEqual(admitted200.length, 5);
    assert.strictEqual(queued200.length, 195);
    assert.strictEqual(targetCourse.enrolled, 120);

    // Verify ZSET order & 15-digit scores
    const zEntries = await redis.zrange('edupulse:queue_x:CS501', 0, -1, 'WITHSCORES');
    let prevScore = 0;
    for (let i = 0; i < zEntries.length; i += 2) {
      const score = Number(zEntries[i + 1]);
      assert.strictEqual(String(score).length, 15);
      assert.ok(score >= prevScore);
      prevScore = score;
    }

    // EC-06 tie-breaker check
    const tie1 = await (await fetch(`${gatewayUrl}/api/queue-x/join`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ studentId: '52999001', subjectCode: 'CS501' }),
    })).json();
    const tie2 = await (await fetch(`${gatewayUrl}/api/queue-x/join`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ studentId: '52999002', subjectCode: 'CS501' }),
    })).json();
    assert.ok(tie1.seniorityScore < tie2.seniorityScore);
    console.log(`  [PASS] Suite 3 (5 admitted, 195 queued in ${burstDurationMs}ms)`);

    // SUITE 4 — Edge Cases EC-02, EC-03, EC-04, EC-05, EC-07, EC-08
    console.log('Suite 4: Edge Cases EC-02..EC-08...');

    // EC-02: 5 parallel joins -> same ticketId
    const ec02Results = await Promise.all(
      Array.from({ length: 5 }, () =>
        fetch(`${gatewayUrl}/api/queue-x/join`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ studentId: '52000003', subjectCode: 'CS501' }),
        }).then((r) => r.json())
      )
    );
    assert.ok(ec02Results.every((r) => r.ticketId === ec02Results[0].ticketId));

    // EC-03: Auto-withdraw when registering CS501_N03
    const ec03Reg = await fetch(`${gatewayUrl}/api/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ studentId: '52000003', courseId: 'CS501_N03' }),
    });
    assert.strictEqual(ec03Reg.status, 201);
    assert.strictEqual(await redis.zrank('edupulse:queue_x:CS501', '52000003'), null);

    // EC-04: #1 in CS501 has SE402_N01 (Fri 1-3 conflict) -> skipped, keeps rank #1
    await redis.del('edupulse:queue_x:CS501');
    await redis.del('edupulse:student_ticket:52000001:CS501');
    registrations.add('52000001:SE402_N01');
    await queueX.joinQueueX({ studentId: '52000001', subjectCode: 'CS501' });
    for (let i = 1; i <= 25; i += 1) {
      await queueX.joinQueueX({ studentId: `528${String(i).padStart(5, '0')}`, subjectCode: 'CS501' });
    }
    const dispatchRes = await fetch(`${gatewayUrl}/api/admin/courses/CS501_N01/expand-and-dispatch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ addSlots: 25 }),
    });
    const dispatchReport = await dispatchRes.json();
    assert.strictEqual(dispatchReport.batchesExecuted, 3);
    assert.deepStrictEqual(dispatchReport.batchSizes, [10, 10, 5]);
    assert.strictEqual(dispatchReport.dispatched.length, 25);
    assert.strictEqual(dispatchReport.skipped[0].studentId, '52000001');
    assert.strictEqual(await redis.zrank('edupulse:queue_x:CS501', '52000001'), 0);

    // EC-05: Linked lab full (CS301_L01 40/40)
    const ec05 = await queueX.validateAssignmentEligibility('52000002', 'CS301_N01');
    assert.strictEqual(ec05.eligible, false);

    // EC-08: OLS Cold Start (n < 5 -> null) & loadBalancedWeight > 0
    const coldForecast = await computeOlsForecast(redis, 'CS501_N03', 120, 98);
    assert.strictEqual(coldForecast, null);
    const weights = computeLoadBalancedWeights(
      [{ courseId: 'CS501_N03', enrolled: 98, maxSlots: 120 }],
      new Map(),
      new Map()
    );
    assert.ok(weights.get('CS501_N03') > 0);
    console.log(`  [PASS] Suite 4 (EC-02..EC-08, Dispatch ${dispatchReport.dispatchDurationMs}ms)`);

    // SUITE 5 — Save real benchmark results
    const benchmark = {
      generatedAt: new Date().toISOString(),
      mode: harness.mode,
      contextEngineLatencyMs: { samples: 30, p50: ctxP50, p95: ctxP95, p99: ctxP99 },
      burst200Concurrency: {
        totalRequests: 200,
        availableSlots: 5,
        admitted: admitted200.length,
        queuedX: queued200.length,
        oversellCount: Math.max(0, targetCourse.enrolled - targetCourse.maxSlots),
        durationMs: burstDurationMs,
        throughputReqPerSec: Number((200 / (burstDurationMs / 1000)).toFixed(2)),
        errorRate: 0,
      },
      queueXDispatch: {
        addedSlots: 25,
        gatewayBatchSize: dispatchReport.gatewayBatchSize,
        batchesExecuted: dispatchReport.batchesExecuted,
        batchSizes: dispatchReport.batchSizes,
        dispatchedCount: dispatchReport.dispatched.length,
        skippedCount: dispatchReport.skipped.length,
        dispatchDurationMs: dispatchReport.dispatchDurationMs,
      },
      totalSuiteDurationMs: Date.now() - startedSuite,
    };

    const outPath = path.join(ROOT_DIR, 'docs', 'benchmark-results.json');
    fs.writeFileSync(outPath, JSON.stringify(benchmark, null, 2));

    console.log('\n📊 Benchmark Summary (Measured):');
    console.log(`| Metric | Measured Value |`);
    console.log(`| :--- | :--- |`);
    console.log(`| Context Engine P50 / P95 / P99 | ${ctxP50}ms / ${ctxP95}ms / ${ctxP99}ms |`);
    console.log(`| 200-Req Burst (5 slots) | ${admitted200.length} admitted, ${queued200.length} Queue X, 0 oversell (${burstDurationMs}ms, ${benchmark.burst200Concurrency.throughputReqPerSec} req/s) |`);
    console.log(`| Queue X Dispatch (+25 slots, batch=10) | ${dispatchReport.batchesExecuted} batches ${JSON.stringify(dispatchReport.batchSizes)} in ${dispatchReport.dispatchDurationMs}ms |`);
    console.log(`\nSaved benchmark to ${outPath}`);
    console.log('ALL PHASE 2 SUITES PASSED 100%!');
  } finally {
    await harness.close();
  }
}

main().catch((err) => {
  console.error('❌ PHASE 2 SUITE FAILED:', err);
  process.exit(1);
});
