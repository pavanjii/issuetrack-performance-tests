import loadScenario, { setup as loadSetup, teardown as loadTeardown } from './load.js';

// Spike test: steady load, a sudden jump to 200 users, then back to steady load.
// The question is whether the API recovers, so the "before" and "recovery"
// scenarios are held to the same p95 target (500 ms).
export const setup = loadSetup;
export const teardown = loadTeardown;

export function steady(data) {
  loadScenario(data);
}

export function spike(data) {
  loadScenario(data);
}

export function recovery(data) {
  loadScenario(data);
}

export const options = {
  setupTimeout: '120s',
  teardownTimeout: '120s',
  scenarios: {
    before: {
      executor: 'constant-vus',
      vus: 10,
      duration: '30s',
      exec: 'steady',
    },
    spike: {
      executor: 'ramping-vus',
      startVUs: 10,
      startTime: '30s',
      exec: 'spike',
      stages: [
        { duration: '10s', target: 200 },
        { duration: '30s', target: 200 },
        { duration: '10s', target: 10 },
      ],
    },
    recovery: {
      executor: 'constant-vus',
      vus: 10,
      duration: '60s',
      startTime: '80s',
      exec: 'recovery',
    },
  },
  thresholds: {
    http_req_failed: ['rate<0.01'],
    'http_req_duration{scenario:before}': ['p(95)<500'],
    'http_req_duration{scenario:recovery}': ['p(95)<500'],
  },
};
