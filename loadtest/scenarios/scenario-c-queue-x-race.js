import http from 'k6/http';
import { check, sleep } from 'k6';
import { Counter, Trend } from 'k6/metrics';

const GATEWAY_URL = __ENV.GATEWAY_URL || 'http://localhost:3002';

const queueXJoined = new Counter('queue_x_joined');
const queueXLatency = new Trend('queue_x_join_latency_ms');

export const options = {
  scenarios: {
    queue_x_burst: {
      executor: 'shared-iterations',
      vus: 50,
      iterations: 200,
      maxDuration: '30s',
    },
  },
  thresholds: {
    http_req_failed: ['rate<0.01'],
    queue_x_join_latency_ms: ['p(95)<300'],
  },
};

export default function () {
  const vuId = __VU;
  const iter = __ITER;
  const studentId = `520${String((vuId * 100 + iter) % 90000 + 10000)}`;

  const payload = JSON.stringify({
    studentId,
    subjectCode: 'CS501',
    preferredCourseId: 'CS501_N01',
  });

  const start = Date.now();
  const res = http.post(`${GATEWAY_URL}/api/queue-x/join`, payload, {
    headers: { 'Content-Type': 'application/json' },
  });
  queueXLatency.add(Date.now() - start);

  const ok = check(res, {
    'status is 200 or 201': (r) => r.status === 200 || r.status === 201,
    'has 15-digit seniorityScore': (r) => {
      try {
        const body = r.json();
        return String(body.seniorityScore || '').length === 15;
      } catch (_) {
        return false;
      }
    },
  });

  if (ok) queueXJoined.add(1);
  sleep(0.05);
}
