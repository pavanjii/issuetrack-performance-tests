import http from 'k6/http';
import { check, fail } from 'k6';

export const BASE_URL = __ENV.BASE_URL || 'http://localhost:3000';

// Logs in once and returns the JWT. Credentials come from -e flags, never from code.
export function login() {
  const user = __ENV.API_USER;
  const pass = __ENV.API_PASS;
  if (!user || !pass) {
    fail('Set credentials: k6 run -e API_USER=... -e API_PASS=... <script>');
  }
  const res = http.post(
    `${BASE_URL}/auth/token`,
    JSON.stringify({ username: user, password: pass }),
    { headers: { 'Content-Type': 'application/json' }, tags: { endpoint: 'login' } }
  );
  const ok = check(res, {
    'login: status is 200': (r) => r.status === 200,
  });
  if (!ok) fail(`Login failed with status ${res.status}: ${res.body}`);
  return res.json('token');
}

export function authParams(token, endpoint) {
  return {
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    tags: { endpoint },
  };
}

export function createIssue(token, title, extra = {}, endpoint = 'create_issue') {
  return http.post(
    `${BASE_URL}/issues`,
    JSON.stringify({ title, description: 'created by k6', ...extra }),
    authParams(token, endpoint)
  );
}