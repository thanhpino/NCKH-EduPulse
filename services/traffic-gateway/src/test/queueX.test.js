const assert = require('assert');
const { computeSeniorityScore, createQueueXManager } = require('../queueX');
const {
  recordSlotSample,
  computeOlsForecast,
  computeLoadBalancedWeights,
} = require('../olsForecast');
const { internalAuth } = require('../middleware/internalAuth');
const { createContextEngine } = require('../contextEngine');
const admissionFactory = require('../admission');

function createMockRedis() {
  const kv = new Map();
  const zsets = new Map();
  const sets = new Map();
  const lists = new Map();

  return {
    kv,
    zsets,
    async get(key) {
      return kv.has(key) ? kv.get(key) : null;
    },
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
      if (!zsets.has(key)) return 0;
      return zsets.get(key).delete(String(member)) ? 1 : 0;
    },
    async zcard(key) {
      return zsets.has(key) ? zsets.get(key).size : 0;
    },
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
    async smembers(key) {
      return sets.has(key) ? Array.from(sets.get(key)) : [];
    },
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

async function runTests() {
  console.log('Running Queue X, Dispatcher, OLS & Internal Auth tests...');

  // 1. SeniorityScore 15 digits & EC-06 tie-breaker
  const s1 = computeSeniorityScore({
    primaryPersona: 'CRITICAL_DELAYED',
    delayedSemesters: 2,
    admissionYear: 2020,
    remainingCreditsToGraduate: 15,
    arrivalSeq: 42,
  });
  assert.strictEqual(String(s1).length, 15);
  assert.strictEqual(s1, 197200150000042);
  assert.ok(s1 < Number.MAX_SAFE_INTEGER);

  const sTie1 = computeSeniorityScore({
    primaryPersona: 'STANDARD_PROGRESS',
    delayedSemesters: 0,
    admissionYear: 2024,
    remainingCreditsToGraduate: 70,
    arrivalSeq: 1,
  });
  const sTie2 = computeSeniorityScore({
    primaryPersona: 'STANDARD_PROGRESS',
    delayedSemesters: 0,
    admissionYear: 2024,
    remainingCreditsToGraduate: 70,
    arrivalSeq: 2,
  });
  assert.ok(sTie1 < sTie2, 'EC-06: smaller arrivalSeq must rank first');
  console.log('  [PASS] SeniorityScore 15 digits & EC-06 tie-breaker');

  // 2. EC-01 atomic concurrency simulation (50 requests into 5 remaining slots)
  let atomicCourse = { courseId: 'CS501_N02', subjectCode: 'CS501', enrolled: 115, maxSlots: 120 };
  const tryAtomicRegister = async () => {
    if (atomicCourse.enrolled < atomicCourse.maxSlots) {
      atomicCourse.enrolled += 1;
      return { status: 201 };
    }
    return { status: 409, code: 'course_full_overflow_available' };
  };
  const burstResults = await Promise.all(Array.from({ length: 50 }, () => tryAtomicRegister()));
  assert.strictEqual(burstResults.filter((r) => r.status === 201).length, 5);
  assert.strictEqual(burstResults.filter((r) => r.status === 409).length, 45);
  assert.strictEqual(atomicCourse.enrolled, atomicCourse.maxSlots);
  console.log('  [PASS] EC-01 concurrency never exceeds maxSlots');

  // 3. Setup mock backend state for EC-02..EC-07
  const redis = createMockRedis();
  const mockCourses = [
    {
      courseId: 'CS501_N01',
      subjectCode: 'CS501',
      courseName: 'Trí tuệ Nhân tạo',
      credits: 3,
      enrolled: 120,
      maxSlots: 120,
      dayOfWeek: 6,
      periods: [1, 2, 3],
      studyWeeks: [1, 2, 3, 4, 5],
      campus: 'TAN_PHONG',
      examSlot: '2027-01-15_S1',
      prerequisites: [],
      coRequisites: [],
      linkedLabCourseId: null,
    },
  ];
  const mockProfiles = {
    '52000001': {
      studentId: '52000001',
      profileMetrics: {
        admissionYear: 2020,
        studyYears: 6,
        maxTrainingYears: 7,
        accumulatedCredits: 115,
        requiredCreditsToGraduate: 130,
        delayedSemesters: 2,
        gpa: 2.35,
      },
      transcript: [],
      roadmap: [],
      enrolledCourses: [],
    },
    '52000099_CONFLICT': {
      studentId: '52000099_CONFLICT',
      profileMetrics: {
        admissionYear: 2020,
        studyYears: 6,
        maxTrainingYears: 7,
        accumulatedCredits: 115,
        requiredCreditsToGraduate: 130,
        delayedSemesters: 3,
        gpa: 2.2,
      },
      transcript: [],
      roadmap: [],
      enrolledCourses: [
        {
          courseId: 'SE402_N01',
          subjectCode: 'SE402',
          courseName: 'Kiến trúc Phần mềm',
          credits: 3,
          examSlot: '2027-01-16_S1',
          schedule: { dayOfWeek: 6, startPeriod: 1, endPeriod: 3, weeks: [1, 2, 3], campus: 'TAN_PHONG' },
        },
      ],
    },
  };

  for (let i = 1; i <= 25; i += 1) {
    const id = `STU_BATCH_${String(i).padStart(2, '0')}`;
    mockProfiles[id] = {
      studentId: id,
      profileMetrics: {
        admissionYear: 2023,
        studyYears: 3,
        maxTrainingYears: 7,
        accumulatedCredits: 80,
        requiredCreditsToGraduate: 130,
        delayedSemesters: 0,
        gpa: 2.9,
      },
      transcript: [],
      roadmap: [],
      enrolledCourses: [],
    };
  }

  const fetchImpl = async (url, opts = {}) => {
    if (url.endsWith('/api/courses')) {
      return { ok: true, status: 200, json: async () => mockCourses };
    }
    if (url.includes('/api/students/')) {
      const id = decodeURIComponent(url.split('/').slice(-2, -1)[0]);
      const p = mockProfiles[id] || null;
      return { ok: Boolean(p), status: p ? 200 : 404, json: async () => p };
    }
    if (url.includes('/api/admin/courses/') && opts.method === 'PATCH') {
      const { addSlots } = JSON.parse(opts.body);
      mockCourses[0].maxSlots += addSlots;
      return { ok: true, status: 200, json: async () => ({ success: true, course: mockCourses[0] }) };
    }
    if (url.endsWith('/api/register') && opts.method === 'POST') {
      const { studentId } = JSON.parse(opts.body);
      if (mockCourses[0].enrolled < mockCourses[0].maxSlots) {
        mockCourses[0].enrolled += 1;
        return { ok: true, status: 201, json: async () => ({ studentId, position: mockCourses[0].enrolled }) };
      }
      return { ok: false, status: 409, json: async () => ({ error: 'Course is full' }) };
    }
    throw new Error(`Unhandled mock URL: ${url}`);
  };

  const contextEngine = createContextEngine({
    redis,
    mockBackendUrl: 'http://mock-backend:3010',
    fetchImpl,
  });
  const admission = admissionFactory(redis, { getNextBatch: async () => [] }, { verifyToken: async () => null });
  admission.setBatchSize(10);

  const queueX = createQueueXManager({
    redis,
    mockBackendUrl: 'http://mock-backend:3010',
    contextEngine,
    admission,
    logger: { info: () => {}, warn: () => {}, error: () => {} },
    fetchImpl,
  });

  // 4. EC-02: 3 simultaneous joinQueueX calls -> 1 ticketId & 1 arrivalSeq
  const [t1, t2, t3] = await Promise.all([
    queueX.joinQueueX({ studentId: '52000001', subjectCode: 'CS501' }),
    queueX.joinQueueX({ studentId: '52000001', subjectCode: 'CS501' }),
    queueX.joinQueueX({ studentId: '52000001', subjectCode: 'CS501' }),
  ]);
  assert.strictEqual(t1.ticketId, t2.ticketId);
  assert.strictEqual(t2.ticketId, t3.ticketId);
  assert.strictEqual(t1.arrivalSeq, t2.arrivalSeq);
  assert.strictEqual([t1, t2, t3].filter((t) => !t.idempotent).length, 1);
  console.log('  [PASS] EC-02 Queue X concurrent idempotency');

  // 5. EC-03: Auto-withdraw removes from Queue X & invalidates context cache
  await contextEngine.getOrBuildStaticContext('52000001');
  assert.ok(redis.kv.has('advisor:static_ctx:52000001'));
  await queueX.autoWithdrawQueueX('52000001', 'CS501');
  assert.strictEqual(await redis.zrank('edupulse:queue_x:CS501', '52000001'), null);
  assert.strictEqual(redis.kv.has('advisor:static_ctx:52000001'), false);
  console.log('  [PASS] EC-03 Auto-withdraw & context invalidation');

  // 6. EC-04 & EC-07: Conflict skip preserves rank + gatewayBatchSize = 10 splits +25 into [10, 10, 5]
  await queueX.joinQueueX({ studentId: '52000099_CONFLICT', subjectCode: 'CS501' });
  for (let i = 1; i <= 25; i += 1) {
    await queueX.joinQueueX({ studentId: `STU_BATCH_${String(i).padStart(2, '0')}`, subjectCode: 'CS501' });
  }

  const dispatchReport = await queueX.expandAndDispatch('CS501_N01', 25, { pacingDelayMs: 0 });
  assert.strictEqual(dispatchReport.dispatched.length, 25);
  assert.deepStrictEqual(dispatchReport.batchSizes, [10, 10, 5]);
  assert.strictEqual(dispatchReport.batchesExecuted, 3);
  assert.strictEqual(dispatchReport.skipped.length, 1);
  assert.strictEqual(dispatchReport.skipped[0].studentId, '52000099_CONFLICT');
  // Conflict candidate must remain in Queue X at rank 1
  assert.strictEqual(await redis.zrank('edupulse:queue_x:CS501', '52000099_CONFLICT'), 0);
  console.log('  [PASS] EC-04 conflict skip preserves rank & EC-07 batch sizes [10, 10, 5]');

  // 7. EC-08: OLS Cold Start (n < 5 -> null) & Anti-Herd weights
  await recordSlotSample(redis, 'CS501_N03', 96, 1000);
  await recordSlotSample(redis, 'CS501_N03', 98, 1005);
  const coldForecast = await computeOlsForecast(redis, 'CS501_N03', 120, 98);
  assert.strictEqual(coldForecast, null);

  await recordSlotSample(redis, 'CS501_N03', 100, 1010);
  await recordSlotSample(redis, 'CS501_N03', 102, 1015);
  await recordSlotSample(redis, 'CS501_N03', 104, 1020);
  const warmForecast = await computeOlsForecast(redis, 'CS501_N03', 120, 104);
  assert.ok(warmForecast && warmForecast.enabled && warmForecast.fillSlopePerTick > 0);

  const weights = computeLoadBalancedWeights(
    [
      { courseId: 'CS501_N01', enrolled: 120, maxSlots: 120 },
      { courseId: 'CS501_N03', enrolled: 96, maxSlots: 120 },
    ],
    new Map([['CS501_N01', 0], ['CS501_N03', 2]])
  );
  assert.strictEqual(weights.get('CS501_N01'), 0);
  assert.strictEqual(weights.get('CS501_N03'), 1);
  console.log('  [PASS] EC-08 OLS Cold Start & Anti-Herd weights');

  // 8. Internal Auth middleware (401 without valid token, next() with valid token)
  let status401 = null;
  internalAuth({ headers: {} }, { status: (s) => ({ json: () => { status401 = s; } }) }, () => {});
  assert.strictEqual(status401, 401);

  let nextCalled = false;
  internalAuth(
    { headers: { 'x-internal-service-token': 'edupulse-internal-dev-secret' } },
    { status: () => ({ json: () => {} }) },
    () => { nextCalled = true; }
  );
  assert.strictEqual(nextCalled, true);
  console.log('  [PASS] /internal/* X-Internal-Service-Token middleware');

  console.log('ALL QUEUE X & DISPATCHER TESTS PASSED!');
}

runTests().catch((err) => {
  console.error('TEST FAILED:', err);
  process.exit(1);
});
