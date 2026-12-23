const assert = require('assert');
const { performance } = require('perf_hooks');
const { classifyPersona, URGENCY_WEIGHTS } = require('../academicRules');
const { evaluateCourseConflicts } = require('../conflictMatrix');
const {
  computeStaticContext,
  createContextEngine,
  generatePseudonymId,
} = require('../contextEngine');

function createInMemoryRedis() {
  const store = new Map();
  return {
    store,
    async get(key) {
      return store.has(key) ? store.get(key) : null;
    },
    async set(key, value, ...args) {
      const hasNX = args.includes('NX');
      if (hasNX && store.has(key)) {
        return null;
      }
      store.set(key, String(value));
      return 'OK';
    },
    async del(...keys) {
      let count = 0;
      for (const k of keys) {
        if (store.delete(k)) count += 1;
      }
      return count;
    },
  };
}

const PROFILES = {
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
    missingTranscript: false,
    transcript: [
      { subjectCode: 'CS101', status: 'PASSED', credits: 3 },
      { subjectCode: 'CS201', status: 'PASSED', credits: 3 },
      { subjectCode: 'CS501', status: 'FAILED', credits: 3 },
    ],
    roadmap: [
      {
        subjectCode: 'SE402',
        courseName: 'Kiến trúc Phần mềm & Microservices',
        credits: 3,
        isRetake: false,
        isPrerequisiteBlocker: false,
        isGraduationGate: true,
        isCoreCurrentTerm: true,
        coRequisites: [],
        linkedLabRequired: false,
      },
      {
        subjectCode: 'CS501',
        courseName: 'Trí tuệ Nhân tạo',
        credits: 3,
        isRetake: true,
        isPrerequisiteBlocker: true,
        isGraduationGate: true,
        isCoreCurrentTerm: false,
        coRequisites: [],
        linkedLabRequired: false,
      },
    ],
    enrolledCourses: [
      {
        courseId: 'SS201_N01',
        subjectCode: 'SS201',
        courseName: 'Pháp luật Đại cương',
        credits: 3,
        examSlot: '2027-01-12_S1',
        schedule: {
          dayOfWeek: 2,
          startPeriod: 1,
          endPeriod: 3,
          weeks: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15],
          campus: 'TAN_PHONG',
          room: 'A101',
        },
      },
    ],
  },
  '52000002': {
    studentId: '52000002',
    profileMetrics: {
      admissionYear: 2022,
      studyYears: 4,
      maxTrainingYears: 7,
      accumulatedCredits: 118,
      requiredCreditsToGraduate: 130,
      delayedSemesters: 0,
      gpa: 3.05,
    },
    missingTranscript: false,
    transcript: [],
    roadmap: [],
    enrolledCourses: [],
  },
  '52000003': {
    studentId: '52000003',
    profileMetrics: {
      admissionYear: 2024,
      studyYears: 2,
      maxTrainingYears: 7,
      accumulatedCredits: 82,
      requiredCreditsToGraduate: 130,
      delayedSemesters: 0,
      gpa: 3.68,
    },
    missingTranscript: false,
    transcript: [],
    roadmap: [],
    enrolledCourses: [],
  },
  '52000004': {
    studentId: '52000004',
    profileMetrics: {
      admissionYear: 2024,
      studyYears: 2,
      maxTrainingYears: 7,
      accumulatedCredits: 60,
      requiredCreditsToGraduate: 130,
      delayedSemesters: 0,
      gpa: 2.85,
    },
    missingTranscript: false,
    transcript: [],
    roadmap: [],
    enrolledCourses: [],
  },
  '52400099': {
    studentId: '52400099',
    profileMetrics: {
      admissionYear: 2024,
      studyYears: 2,
      maxTrainingYears: 7,
      accumulatedCredits: 0,
      requiredCreditsToGraduate: 130,
      delayedSemesters: 0,
      gpa: null,
    },
    missingTranscript: true,
    transcript: null,
    roadmap: null,
    enrolledCourses: [
      {
        courseId: 'CS201_N01',
        subjectCode: 'CS201',
        courseName: 'Cấu trúc Dữ liệu & Giải thuật',
        credits: 3,
        examSlot: '2027-01-10_S1',
        schedule: {
          dayOfWeek: 2,
          startPeriod: 1,
          endPeriod: 3,
          weeks: [1, 2, 3, 4, 5],
          campus: 'TAN_PHONG',
          room: 'B101',
        },
      },
    ],
  },
};

async function runTests() {
  console.log('Running Context Engine acceptance tests...');

  // 1. Persona classification (4 personas)
  assert.strictEqual(classifyPersona(PROFILES['52000001'].profileMetrics).primaryPersona, 'CRITICAL_DELAYED');
  assert.strictEqual(classifyPersona(PROFILES['52000002'].profileMetrics).primaryPersona, 'GRADUATING_SENIOR');
  assert.strictEqual(classifyPersona(PROFILES['52000003'].profileMetrics).primaryPersona, 'EARLY_GRADUATION');
  assert.strictEqual(classifyPersona(PROFILES['52000004'].profileMetrics).primaryPersona, 'STANDARD_PROGRESS');
  console.log('  [PASS] 4 PrimaryPersona classifications');

  // 2. Pseudonym & UrgencyScore sorting
  const ctx1 = computeStaticContext(PROFILES['52000001']);
  assert.strictEqual(ctx1.schemaVersion, '1.0.0');
  assert.strictEqual(ctx1.contextStatus, 'READY');
  assert.ok(ctx1.staticContext.pseudonymId.startsWith('STU_SESSION_'));
  assert.ok(!ctx1.staticContext.pseudonymId.includes('52000001'));
  assert.strictEqual(ctx1.staticContext.pseudonymId, generatePseudonymId('52000001'));
  assert.strictEqual(ctx1.staticContext.mustTakeCourses[0].subjectCode, 'CS501');
  assert.strictEqual(
    ctx1.staticContext.mustTakeCourses[0].urgencyScore,
    URGENCY_WEIGHTS.RETAKE_MANDATORY + URGENCY_WEIGHTS.PREREQUISITE_BLOCKER + URGENCY_WEIGHTS.GRADUATION_GATE
  );
  assert.strictEqual(ctx1.staticContext.mustTakeCourses[1].subjectCode, 'SE402');
  console.log('  [PASS] Pseudonym & urgencyScore sorting');

  // 3. 6-Dimension Conflict Matrix
  const allCoursesMap = new Map([
    ['CS301_L01', { courseId: 'CS301_L01', subjectCode: 'CS301L', enrolled: 40, maxSlots: 40 }],
  ]);

  const baseCtx = {
    creditPolicy: { minCredits: 10, maxCredits: 18, currentEnrolledCredits: 16 },
    enrolledCourses: PROFILES['52000001'].enrolledCourses,
  };

  // Dim 1: TIME_WEEK_OVERLAP
  const timeConflict = evaluateCourseConflicts(
    {
      courseId: 'XX101_N01',
      subjectCode: 'XX101',
      credits: 2,
      dayOfWeek: 2,
      periods: [2, 3],
      studyWeeks: [1, 2],
      campus: 'TAN_PHONG',
      examSlot: '2027-01-29_S1',
    },
    baseCtx,
    allCoursesMap
  );
  assert.ok(timeConflict.hasConflict);
  assert.ok(timeConflict.conflicts.some((c) => c.type === 'TIME_WEEK_OVERLAP'));

  // Dim 2 & 3: CAMPUS_TRAVEL_CONFLICT + EXAM_SLOT_OVERLAP
  const campusAndExamConflict = evaluateCourseConflicts(
    {
      courseId: 'CS401_N01',
      subjectCode: 'CS401',
      credits: 2,
      dayOfWeek: 2,
      periods: [4, 5, 6],
      studyWeeks: [1, 2, 3],
      campus: 'BAO_LOC',
      examSlot: '2027-01-12_S1',
    },
    baseCtx,
    allCoursesMap
  );
  assert.ok(campusAndExamConflict.conflicts.some((c) => c.type === 'CAMPUS_TRAVEL_CONFLICT'));
  assert.ok(campusAndExamConflict.conflicts.some((c) => c.type === 'EXAM_SLOT_OVERLAP'));

  // Dim 4, 5, 6: LINKED_LAB_CONFLICT + COREQUISITE_MISSING + CREDIT_LIMIT_EXCEEDED
  const labCoreqCreditConflict = evaluateCourseConflicts(
    {
      courseId: 'CS301_N01',
      subjectCode: 'CS301',
      credits: 3,
      dayOfWeek: 5,
      periods: [1, 2, 3],
      studyWeeks: [1, 2, 3],
      campus: 'TAN_PHONG',
      examSlot: '2027-01-22_S1',
      linkedLabCourseId: 'CS301_L01',
      coRequisites: ['CS999'],
      prerequisites: ['CS888'],
    },
    baseCtx,
    allCoursesMap,
    { passedSubjects: new Set(['CS101']), isPartial: false }
  );
  assert.ok(labCoreqCreditConflict.conflicts.some((c) => c.type === 'LINKED_LAB_CONFLICT'));
  assert.ok(labCoreqCreditConflict.conflicts.some((c) => c.type === 'COREQUISITE_MISSING'));
  assert.ok(labCoreqCreditConflict.conflicts.some((c) => c.type === 'CREDIT_LIMIT_EXCEEDED'));
  console.log('  [PASS] 6-dimension Conflict Matrix');

  // 4. CPU latency benchmark (< 15ms per student)
  const iterations = 100;
  const start = performance.now();
  for (let i = 0; i < iterations; i += 1) {
    computeStaticContext(PROFILES['52000001']);
  }
  const avgMs = (performance.now() - start) / iterations;
  assert.ok(avgMs < 15, `Expected avg CPU < 15ms, got ${avgMs.toFixed(3)}ms`);
  console.log(`  [PASS] CPU benchmark avg = ${avgMs.toFixed(3)}ms (< 15ms)`);

  // 5. EC-09 Single-Flight Lock -> BUILDING after 600ms
  const redis = createInMemoryRedis();
  await redis.set('edupulse:lock:ctx:52000001', '1', 'NX', 'PX', 5000);
  const engine = createContextEngine({
    redis,
    mockBackendUrl: 'http://mock-backend:3010',
    fetchImpl: async (url) => {
      const id = url.split('/').slice(-2, -1)[0];
      const profile = PROFILES[id] || null;
      return {
        ok: Boolean(profile),
        status: profile ? 200 : 404,
        json: async () => profile,
      };
    },
  });

  const buildingResult = await engine.getOrBuildStaticContext('52000001');
  assert.strictEqual(buildingResult.contextStatus, 'BUILDING');
  assert.strictEqual(buildingResult.staticContext, null);
  await redis.del('edupulse:lock:ctx:52000001');
  console.log('  [PASS] EC-09 Single-Flight Lock returns BUILDING');

  // 6. EC-10 Partial Data (52400099)
  const partialResult = await engine.getOrBuildStaticContext('52400099');
  assert.strictEqual(partialResult.contextStatus, 'PARTIAL');
  assert.deepStrictEqual(partialResult.staticContext.mustTakeCourses, []);
  assert.strictEqual(partialResult.staticContext.enrolledCourses.length, 1);
  console.log('  [PASS] EC-10 Partial Data (52400099)');

  // 7. Partial prerequisite note (PARTIAL_UNVERIFIED)
  const partialConflict = evaluateCourseConflicts(
    {
      courseId: 'CS501_N01',
      subjectCode: 'CS501',
      credits: 3,
      dayOfWeek: 6,
      periods: [1, 2, 3],
      studyWeeks: [1, 2, 3],
      campus: 'TAN_PHONG',
      examSlot: '2027-01-15_S1',
      prerequisites: ['CS201'],
    },
    { creditPolicy: { minCredits: 12, maxCredits: 20, currentEnrolledCredits: 0 }, enrolledCourses: [] },
    allCoursesMap,
    { isPartial: true }
  );
  assert.strictEqual(partialConflict.hasConflict, false);
  assert.ok(partialConflict.notes.includes('PARTIAL_UNVERIFIED'));
  console.log('  [PASS] Conflict Matrix PARTIAL_UNVERIFIED note');

  // 8. Cache hit & invalidateStaticContext
  const readyResult = await engine.getOrBuildStaticContext('52000001');
  assert.strictEqual(readyResult.contextStatus, 'READY');
  assert.ok(redis.store.has('advisor:static_ctx:52000001'));
  await engine.invalidateStaticContext('52000001');
  assert.strictEqual(redis.store.has('advisor:static_ctx:52000001'), false);
  console.log('  [PASS] Cache write & immediate invalidation');

  // 9. Backend error/timeout returns FAILED with staticContext: null
  const failingEngine = createContextEngine({
    redis: createInMemoryRedis(),
    mockBackendUrl: 'http://mock-backend:3010',
    logger: { warn: () => {}, error: () => {} },
    fetchImpl: async () => {
      throw new Error('Request timed out');
    },
  });
  const failedResult = await failingEngine.getOrBuildStaticContext('52000001');
  assert.strictEqual(failedResult.contextStatus, 'FAILED');
  assert.strictEqual(failedResult.isStale, true);
  assert.strictEqual(failedResult.staticContext, null);
  console.log('  [PASS] Profile timeout returns FAILED with staticContext: null');

  console.log('ALL CONTEXT ENGINE TESTS PASSED!');
}

runTests().catch((err) => {
  console.error('TEST FAILED:', err);
  process.exit(1);
});
