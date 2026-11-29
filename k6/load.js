import http from 'k6/http';
import { check, fail, sleep } from 'k6';
import { BASE_URL, login, authParams, createIssue } from './lib/api.js';

const SEED_COUNT = Number(__ENV.SEED_COUNT || 500);

export const options = {
  stages: [
    { duration: '30s', target: 10 },
    { duration: '1m', target: 10 },
    { duration: '10s', target: 0 },
  ],
  setupTimeout: '120s',
  teardownTimeout: '120s',
  thresholds: {
    http_req_failed: ['rate<0.01'],
    'http_req_duration{endpoint:list_issues}': ['p(95)<500'],
    'http_req_duration{endpoint:get_issue}': ['p(95)<500'],
    'http_req_duration{endpoint:create_issue}': ['p(95)<500'],
    'http_req_duration{endpoint:update_issue}': ['p(95)<500'],
    'http_req_duration{endpoint:delete_issue}': ['p(95)<500'],
  },
};

// Runs once: log in a single time and seed a fixed-size dataset.
export function setup() {
  const token = login();
  const ids = [];
  for (let i = 0; i < SEED_COUNT; i++) {
    const res = createIssue(token, `seed issue ${i}`, { service: 'k6-seed' }, 'seed');
    if (res.status === 201) ids.push(res.json('id'));
  }
  if (ids.length === 0) fail('Seeding failed: no issues were created');
  return { token, ids };
}

export default function (data) {
  const { token, ids } = data;
  const roll = Math.random() * (__ENV.READ_ONLY ? 0.9 : 1);

  if (roll < 0.7) {
    // 70%: list all issues
    const res = http.get(`${BASE_URL}/issues`, authParams(token, 'list_issues'));
    check(res, { 'list: 200': (r) => r.status === 200 });
  } else if (roll < 0.9) {
    // 20%: read one seeded issue
    const id = ids[Math.floor(Math.random() * ids.length)];
    const res = http.get(`${BASE_URL}/issues/${id}`, authParams(token, 'get_issue'));
    check(res, { 'get: 200': (r) => r.status === 200 });
  } else {
    // 10%: write flow (create, update, delete) so the dataset size stays constant
    const created = createIssue(token, `k6 issue ${__VU}-${__ITER}`);
    check(created, { 'create: 201': (r) => r.status === 201 });
    if (created.status === 201) {
      const id = created.json('id');
      const patched = http.patch(
        `${BASE_URL}/issues/${id}`,
        JSON.stringify({ title: `k6 issue ${__VU}-${__ITER} (updated)` }),
        authParams(token, 'update_issue')
      );
      check(patched, { 'patch: 200': (r) => r.status === 200 });
      const del = http.del(`${BASE_URL}/issues/${id}`, null, authParams(token, 'delete_issue'));
      check(del, { 'delete: 204': (r) => r.status === 204 });
    }
  }
  sleep(Number(__ENV.THINK_TIME || 0.5));
}

// Runs once at the end: remove the seeded issues so reruns start clean.
export function teardown(data) {
  for (const id of data.ids) {
    http.del(`${BASE_URL}/issues/${id}`, null, authParams(data.token, 'cleanup'));
  }
}