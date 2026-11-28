import http from 'k6/http';
import { check, fail, group } from 'k6';
import { BASE_URL, login, authParams, createIssue } from './lib/api.js';

export const options = {
  vus: 1,
  iterations: 1,
  thresholds: {
    checks: ['rate==1'],
    http_req_failed: ['rate<0.01'],
  },
};

export default function () {
  group('health', () => {
    const res = http.get(`${BASE_URL}/health`, { tags: { endpoint: 'health' } });
    check(res, { 'health: 200': (r) => r.status === 200 });
  });

  group('auth gate', () => {
    const res = http.get(`${BASE_URL}/issues`, {
      tags: { endpoint: 'list_issues_noauth' },
      responseCallback: http.expectedStatuses(401),
    });
    check(res, { 'no token: 401': (r) => r.status === 401 });
  });

  const token = login();

  group('issue lifecycle', () => {
    const created = createIssue(token, 'smoke test issue');
    if (created.status !== 201) {
      fail(`create failed: ${created.status} ${created.body}`);
    }
    const id = created.json('id');
    check(created, { 'create: 201': (r) => r.status === 201 });

    const list = http.get(`${BASE_URL}/issues`, authParams(token, 'list_issues'));
    check(list, {
      'list: 200': (r) => r.status === 200,
      'list: count is a number': (r) => typeof r.json('count') === 'number',
    });

    const one = http.get(`${BASE_URL}/issues/${id}`, authParams(token, 'get_issue'));
    check(one, {
      'get: 200': (r) => r.status === 200,
      'get: same id': (r) => r.json('id') === id,
    });

    const patched = http.patch(
      `${BASE_URL}/issues/${id}`,
      JSON.stringify({ title: 'smoke test issue (updated)' }),
      authParams(token, 'update_issue')
    );
    check(patched, {
      'patch: 200': (r) => r.status === 200,
      'patch: title updated': (r) => r.json('title') === 'smoke test issue (updated)',
    });

    const del = http.del(`${BASE_URL}/issues/${id}`, null, authParams(token, 'delete_issue'));
    check(del, { 'delete: 204': (r) => r.status === 204 });

    const gone = http.get(`${BASE_URL}/issues/${id}`, {
      ...authParams(token, 'get_issue'),
      responseCallback: http.expectedStatuses(404),
    });
    check(gone, { 'get after delete: 404': (r) => r.status === 404 });
  });
}