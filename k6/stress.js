import loadScenario, { setup as loadSetup, teardown as loadTeardown } from './load.js';

export const setup = loadSetup;
export const teardown = loadTeardown;

export default function (data) {
  loadScenario(data);
}

export const options = {
  stages: [
    { duration: '20s', target: 25 },
    { duration: '40s', target: 25 },
    { duration: '20s', target: 50 },
    { duration: '40s', target: 50 },
    { duration: '20s', target: 100 },
    { duration: '40s', target: 100 },
    { duration: '20s', target: 200 },
    { duration: '40s', target: 200 },
    { duration: '30s', target: 0 },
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