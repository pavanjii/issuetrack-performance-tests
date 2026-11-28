import http from 'k6/http';
import { check, fail } from 'k6';
import { BASE_URL, login, authParams, createIssue } from './lib/api.js';

// One endpoint at a time, no think time.
const TARGETS = ['health', 'get', 'list', 'patch'];
const TARGET = __ENV.TARGET || 'health';
const SEED_COUNT = Number(__ENV.SEED_COUNT || 500);

export const options = {
  vus: Number(__ENV.VUS || 50),
  duration: __ENV.DURATION || '30s',
  setupTimeout: '120s',
  teardownTimeout: '120s',
};

export function setup() {
  if (!TARGETS.includes(TARGET)) {
    fail(`Unknown TARGET "${TARGET}" (use ${TARGETS.join(', ')})`);
  }
  if (TARGET === 'health') return {};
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
  if (TARGET === 'health') {
    const res = http.get(`${BASE_URL}/health`, { tags: { endpoint: 'health' } });
    check(res, { 'health: 200': (r) => r.status === 200 });
  } else if (TARGET === 'get') {
    const id = data.ids[Math.floor(Math.random() * data.ids.length)];
    const res = http.get(`${BASE_URL}/issues/${id}`, authParams(data.token, 'get_issue'));
    check(res, { 'get: 200': (r) => r.status === 200 });
  } else if (TARGET === 'list') {
    const qs = __ENV.LIST_LIMIT ? `?limit=${__ENV.LIST_LIMIT}` : '';
    const res = http.get(`${BASE_URL}/issues${qs}`, authParams(data.token, 'list_issues'));
    check(res, { 'list: 200': (r) => r.status === 200 });
  } else {
    // patch: one write to a seeded issue, so the dataset size stays constant
    const id = data.ids[Math.floor(Math.random() * data.ids.length)];
    const res = http.patch(
      `${BASE_URL}/issues/${id}`,
      JSON.stringify({ title: `patched ${__VU}-${__ITER}` }),
      authParams(data.token, 'update_issue')
    );
    check(res, { 'patch: 200': (r) => r.status === 200 });
  }
}

export function teardown(data) {
  if (!data.ids) return;
  for (const id of data.ids) {
    http.del(`${BASE_URL}/issues/${id}`, null, authParams(data.token, 'cleanup'));
  }
}