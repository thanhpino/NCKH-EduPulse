/**
 * 1-Command Demo Setup Script (< 3000ms)
 * Usage: node scripts/setup-priority-demo.js [--prefill]
 */

const GATEWAY_URL = (process.env.GATEWAY_URL || 'http://localhost:3002').replace(/\/$/, '');
const MOCK_BACKEND_URL = (process.env.MOCK_BACKEND_URL || 'http://localhost:3010').replace(/\/$/, '');
const DASHBOARD_URL = (process.env.DASHBOARD_URL || 'http://localhost:3000').replace(/\/$/, '');
const PREFILL = process.argv.includes('--prefill');

const DEMO_ACCOUNTS = [
  { studentId: '52000001', persona: 'CRITICAL_DELAYED', note: 'K2020, delayed 2 sem, CS501 retake + SE402 conflict' },
  { studentId: '52100002', persona: 'GRADUATING_SENIOR', note: 'K2021, 118/130 TC, needs CS1203' },
  { studentId: '52000003', persona: 'EARLY_GRADUATION', note: 'K2024, GPA 3.68, accelerated' },
  { studentId: '52200003', persona: 'STANDARD_PROGRESS', note: 'K2022, 85/130 TC, on track' },
  { studentId: '52400004', persona: 'STANDARD_PROGRESS', note: 'K2024, 15/130 TC, freshman' },
  { studentId: '52400099', persona: 'PARTIAL (EC-10)', note: 'Missing transcript/roadmap' },
];

async function main() {
  const startedAt = Date.now();

  // Check if services are reachable
  try {
    const [gwHealth, mbHealth] = await Promise.all([
      fetch(`${GATEWAY_URL}/health`, { signal: AbortSignal.timeout(2000) }),
      fetch(`${MOCK_BACKEND_URL}/health`, { signal: AbortSignal.timeout(2000) }),
    ]);
    if (!gwHealth.ok || !mbHealth.ok) {
      throw new Error(`Health check failed (gateway=${gwHealth.status}, mock=${mbHealth.status})`);
    }
  } catch (err) {
    console.error(`[demo:phase2] Services not reachable (${err.message}).`);
    console.error(`Expected Traffic Gateway at ${GATEWAY_URL} and Mock Backend at ${MOCK_BACKEND_URL}.`);
    console.error('Start Docker Compose first: docker compose up -d');
    process.exit(1);
  }

  // 1. Reset Redis queues/advisor cache & MongoDB seed via Gateway (single-flight, avoids E11000 race)
  const gwResetRes = await fetch(`${GATEWAY_URL}/api/queue/reset`, {
    method: 'POST',
    signal: AbortSignal.timeout(3000),
  });

  if (!gwResetRes.ok) {
    throw new Error(`Reset failed (gateway=${gwResetRes.status})`);
  }

  // 2. Optional --prefill: populate Queue X for CS501 + EC-04 schedule conflict on 52000001
  let prefillCount = 0;
  if (PREFILL) {
    const prefillStudents = ['52000001', '52100002', '52000003', '52200003', '52400004', '52000004'];
    await fetch(`${GATEWAY_URL}/api/register/direct`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ studentId: '52000001', courseId: 'SE402_N01' }),
      signal: AbortSignal.timeout(3000),
    });

    const joinResults = await Promise.all(
      prefillStudents.map((studentId) =>
        fetch(`${GATEWAY_URL}/api/queue-x/join`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            studentId,
            subjectCode: 'CS501',
            preferredCourseId: 'CS501_N01',
          }),
          signal: AbortSignal.timeout(3000),
        })
      )
    );
    prefillCount = joinResults.filter((r) => r.ok).length;
  }

  const elapsedMs = Date.now() - startedAt;
  if (elapsedMs >= 3000) {
    throw new Error(`Reset took ${elapsedMs}ms (exceeds 3000ms SLA)`);
  }

  console.log(`\n✅ EduPulse Phase 2 Demo Ready in ${elapsedMs}ms (< 3000ms)`);
  console.log(`   Prefilled Queue X (CS501): ${prefillCount} students`);
  console.log('\n📋 Demo Accounts (Password: Password123@):');
  console.table(DEMO_ACCOUNTS);
  console.log('🔗 URLs:');
  console.log(`   - Login:    ${DASHBOARD_URL}/login`);
  console.log(`   - Register: ${DASHBOARD_URL}/register?mssv=52000001`);
  console.log(`   - Admin:    ${DASHBOARD_URL}/admin`);
}

main().catch((err) => {
  console.error('❌ setup-priority-demo failed:', err.message);
  process.exit(1);
});
