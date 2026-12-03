![k6 smoke test](https://github.com/pavanjii/issuetrack-performance-tests/actions/workflows/k6-smoke.yml/badge.svg)

# IssueTrack API performance tests (k6 and Locust)

Load, stress, spike, and throughput tests for [IssueTrack](https://github.com/pavanjii/issuetrack-api), a small Node.js/Express REST API with JWT authentication and JSON-file storage. The tests showed that response time grew with the amount of stored data. That led to two performance changes in the API, merged as pull requests [#1](https://github.com/pavanjii/issuetrack-api/pull/1) (in-memory cache) and [#2](https://github.com/pavanjii/issuetrack-api/pull/2) (pagination), and each change was measured.

## Key findings

| Finding | Result |
|---|---|
| Latency grew with data size | `GET /issues/:id`: 6.5 ms average at 50 issues, 16.8 ms at 2,000 (10 users) |
| In-memory cache for the store | `GET /issues/:id` at 2,000 issues: **156 to 693 req/s (about 4.4x)**, median of 3 alternating runs |
| Opt-in pagination (`?limit=`) | `GET /issues` at 500 issues: **368 to 480 req/s (+30%)**, responses about 9x smaller (117 KB to 13 KB), median of 3 alternating runs |
| Spike, 10 to 200 users and back | 0% errors in 21,325 requests; p95 was 20.7 ms before the spike and 19.9 ms after it, so the API **recovered fully** |
| Stress test up to 200 users | 0% errors, but p95 stayed above the 500 ms target (about 1.9 s before the cache, about 1.2 s after; the two runs are from separate sessions, so the difference is indicative only) |
| Same workload in Locust | 50 users for 60 s: 6,224 requests, 0 failures, p95 16 ms |

Method, caveats, and the things that did not help are below.

## Test environment

- Machine: AMD Ryzen 5 5625U (6 cores / 12 threads), 15.3 GB RAM, Windows
- Node.js v22.11.0, k6 v2.4.0, Locust (Python)
- k6, Locust, and the API run on the same machine, so they compete for CPU
- API versions tested ([issuetrack-api](https://github.com/pavanjii/issuetrack-api)):
  - `44d1145`: `master` before the cache was merged (baseline)
  - `3d4fb65`: with the in-memory cache
  - `0c6a0e0`: cache plus pagination
- The API's general rate limit is 100 requests per 15 minutes, which would return `429` after the first 100 requests of any load test. For test runs it is raised through an environment variable (`RATE_LIMIT_GENERAL_MAX=1000000`); the default is unchanged.
- Tests log in as a throwaway `loadtest` account created by `scripts/start-api.ps1` for the local test server only. The API writes to a temporary data file (`DB_PATH`), never to real data.

## What is in this repo

| Path | Purpose |
|---|---|
| `k6/lib/api.js` | Shared helpers: login, auth headers, create issue |
| `k6/smoke.js` | One-iteration functional check: health, auth gate (401 without a token), and the create / list / get / update / delete / get-after-delete lifecycle (12 checks) |
| `k6/load.js` | Baseline mixed workload, 10 users, with thresholds |
| `k6/stress.js` | Same workload, stepped up to 200 users |
| `k6/spike.js` | Same workload: steady load, a sudden jump to 200 users, then back to steady load |
| `k6/endpoint.js` | One endpoint at a time (`health`, `get`, `list`, `patch`), no think time, 50 users, for throughput comparisons |
| `locust/locustfile.py` | The same workload and the same pass/fail targets, written in Locust |
| `scripts/start-api.ps1` | Starts the API in test mode |
| `scripts/compare-branches.ps1` | Alternates API branches, runs `endpoint.js` against each, and prints the median |
| `.github/workflows/k6-smoke.yml` | CI: starts the API and runs the smoke test on every push and pull request |
| `results/` | Raw k6 summaries, HTML reports, Locust CSV and HTML output, and `charts/` |

### Workload and thresholds

`load.js`, `stress.js`, `spike.js`, and the Locust scenario seed 500 issues, log in once, then each virtual user loops over a mixed workload:

- 70% `GET /issues` (list)
- 20% `GET /issues/:id` (single read)
- 10% write flow: `POST /issues`, `PATCH /issues/:id`, `DELETE /issues/:id` (keeps the dataset size constant)

Thresholds: p95 below 500 ms and an error rate below 1%. Seeded data is removed in teardown. In k6, requests are tagged per endpoint, and the spike test also tags them per scenario.

### CI

The workflow in `.github/workflows/k6-smoke.yml` checks out the API repository, installs and starts it in test mode, installs k6, and runs `k6/smoke.js` on every push and pull request. The API repository has its own workflow that runs its 66 automated tests.

## Findings

### 1. Latency grew with the size of the data file

Baseline workload, 10 users, 0.5 s think time, before any API changes. Average ms (p95 in brackets); one run per row.

| Issues in file | `GET /issues/:id` | `GET /issues` | `PATCH /issues/:id` | `POST /issues` | `DELETE /issues/:id` |
|---|---|---|---|---|---|
| 50 | 6.5 (8.9) | 7.6 (11.7) | 13.1 (20.0) | 9.8 (15.0) | 9.8 (19.0) |
| 500 | 8.9 (15.0) | 12.8 (29.9) | 18.3 (30.3) | 12.4 (20.4) | 13.0 (24.1) |
| 2,000 | 16.8 (42.0) | 30.7 (57.2) | 35.1 (63.4) | 24.4 (51.3) | 30.0 (57.5) |

![Response time against the number of stored issues](results/charts/latency-vs-dataset-size.png)

Looking up a single issue by ID should cost the same at any size. Instead it grew by about 5 microseconds per stored issue. Calling the store functions directly (no HTTP) shows the same shape:

| Issues | `findById` | `list` | create + remove |
|---|---|---|---|
| 50 | 1.95 ms | 2.21 ms | 9.30 ms |
| 500 | 3.41 ms | 4.24 ms | 12.51 ms |
| 2,000 | 9.45 ms | 14.82 ms | 34.42 ms |

Cause: the store read and parsed the entire JSON file on every request, including single-issue lookups.

### 2. In-memory cache (`perf/store-cache`, pull request #1)

The store keeps the parsed issues in memory and reloads them only when the file's modified time or size changes. Writes still update the file.

**Controlled comparison.** `GET /issues/:id` at 2,000 issues, 50 users, no think time, 30 s per run. `scripts/compare-branches.ps1` alternates the versions, restarting the API each time. Requests per second:

| Version | Run 1 | Run 2 | Run 3 | Median |
|---|---|---|---|---|
| Before cache (`44d1145`) | 156 | 154 | 170 | **156** |
| With cache (`3d4fb65`) | 693 | 663 | 740 | **693** |

![Throughput before and after the cache](results/charts/cache-throughput.png)

The slowest cached run is about 3.9x the fastest uncached run, so the gap is well outside the run-to-run spread (about 10%).

**Baseline workload at 2,000 issues** (10 users, 0.5 s think time; average ms, p95 in brackets; one run per side):

| Endpoint | Before | After |
|---|---|---|
| `GET /issues/:id` | 16.8 (42.0) | 6.5 (17.2) |
| `GET /issues` | 30.7 (57.2) | 23.7 (43.7) |
| `PATCH /issues/:id` | 35.1 (63.4) | 17.4 (31.6) |
| `POST /issues` | 24.4 (51.3) | 15.2 (28.0) |
| `DELETE /issues/:id` | 30.0 (57.5) | 18.1 (39.6) |

![Average response time per endpoint, before and after the cache](results/charts/cache-latency-per-endpoint.png)

All 52 existing API tests passed unchanged.

### 3. Opt-in pagination (`perf/list-pagination`, pull request #2)

`GET /issues` accepts optional `limit` (1 to 100) and `offset`. Without them the response is exactly what it was before, so existing clients are unaffected. With them it returns one page plus `total`, `limit`, and `offset`. Invalid values return `400`.

`GET /issues` at 500 issues, 50 users, no think time, 30 s per run, runs alternated:

| | Run 1 | Run 2 | Run 3 | Median |
|---|---|---|---|---|
| Full list, req/s | 400 | 345 | 368 | **368** |
| `limit=50`, req/s | 486 | 480 | 469 | **480** |

![List throughput and response size, full list against a page of 50](results/charts/pagination-throughput.png)

Median time per request: 136 ms (full) vs 104 ms (`limit=50`). Median p95: 194 ms vs 146 ms. Response size: about 117 KB vs about 13 KB.

A 9x smaller response gave +30% throughput, so most of the remaining cost is elsewhere. Every request still pays for authentication, the rate limiter, filtering, and sorting all matching issues before the page is cut. k6 also shares the CPU with the API and has to receive about 1.3 GB per full-list run, which probably makes the full-list result slightly slower than the server alone would be, so the gain is likely a little overstated. The branch adds 14 tests (66 in total, all passing), with 100% line and branch coverage on the issues controller.

### 4. Spike test: 10 to 200 users and back

`spike.js` runs three scenarios in a row, all with the mixed workload, 0.1 s think time, and 500 seeded issues:

1. **before:** 10 users for 30 s
2. **spike:** 10 users rising to 200 within 10 s, held for 30 s, then back to 10 within 10 s
3. **recovery:** 10 users for 60 s

Thresholds: error rate below 1%, and p95 below 500 ms in the "before" and "recovery" scenarios.

| Phase | Average | p95 | Slowest request |
|---|---|---|---|
| Before the spike (10 users) | 8.2 ms | 20.7 ms | 80 ms |
| Recovery (10 users) | 8.2 ms | 19.9 ms | 71 ms |
| Whole run (includes the spike) | 345 ms | 996 ms | 1.28 s |

All thresholds passed, with 0 failed requests out of 21,325. Latency after the spike matches latency before it, so the API recovered completely. The whole-run p95 of about 1 s comes from the 200-user phase: the other two phases never exceeded 80 ms, so the slow requests in the overall figure can only have come from the spike. The spike phase itself has no threshold; a 500 ms target would not have been met during it.

The HTML report with the live charts is saved in `results/spike-report.html`.

### 5. Stress test up to 200 users

`stress.js`: 25, 50, 100, then 200 users, 0.1 s think time, 500 seeded issues, mixed workload.

| | Before cache | After cache |
|---|---|---|
| Errors | 0% | 0% |
| Average response time | 745 ms | 450 ms |
| p95 | about 1.87 s | about 1.22 s |
| Requests completed (4.5 min) | 28,656 | 44,295 |

Both runs failed the p95 < 500 ms threshold on every endpoint. The API never returned errors; it queued requests and got slower. All endpoints slowed by the same amount, which is the signature of a single-threaded server running out of capacity. **These two runs were taken in separate sessions, so the before/after difference is indicative only.**

Single-endpoint ceilings measured back-to-back in one session on the cache branch (500 issues, 50 users, no think time): `/health` about 2,880 req/s, `GET /issues/:id` about 645 req/s, `GET /issues` (full list) about 318 req/s.

### 6. The same workload in Locust

`locust/locustfile.py` implements the same 70/20/10 mix in Locust, logs in once, seeds 500 issues, and removes them afterwards. It applies the same targets as the k6 tests: failure rate below 1% and p95 below 500 ms. Run: 50 users, spawned at 10 per second, for 60 s, against the current `master`.

| Request | Count | Failures | p95 |
|---|---|---|---|
| **All requests** | **6,224** | **0** | **16 ms** |
| `GET /issues` | 3,604 | 0 | 17 ms |
| `GET /issues/[id]` | 1,044 | 0 | 12 ms |
| `POST /issues` | 526 | 0 | 15 ms |
| `PATCH /issues/[id]` | 525 | 0 | 15 ms |
| `DELETE /issues/[id]` | 525 | 0 | 13 ms |

Median response time was 6 ms, p99 27 ms, and the average throughput about 107 requests per second. The slowest requests were about 220 ms for the list, single-read, and create calls, and about 22 ms for update and delete. Locust's list requests do not ask for a page, so they return the full 500-issue list (about 119 KB on average). These numbers are not compared directly with the k6 baseline, because the user counts differ (50 here, 10 there). The raw output is in `results/locust_stats.csv` and `results/locust-report.html`.

### 7. What did not help

- **Removing the cache's file-status check.** A temporary experiment skipped the modified-time/size check on every read. Mixed workload at 100 users: 167 req/s with the check, 154 req/s without it, with similar p95 (about 610 to 640 ms). No improvement, so the check stays.
- **Profiling.** The Node.js profiler (`--prof`) under load put about 97% of samples in Node's native code and the operating system, and under 3% in JavaScript. There was no single JavaScript hotspot to fix.

## Reproduce

Requires k6 v2.x, Node.js 22, PowerShell, Python 3 (for Locust), and a clone of [issuetrack-api](https://github.com/pavanjii/issuetrack-api). The scripts default to the author's folder paths; pass `-ApiPath` (and `-K6Dir` for the comparison script) or edit the defaults.

Terminal 1 (leave it running):

```powershell
.\scripts\start-api.ps1
```

Terminal 2:

```powershell
# smoke test
k6 run -e API_USER=loadtest -e API_PASS=LoadTest2026 k6\smoke.js

# baseline (10 users)
k6 run -e API_USER=loadtest -e API_PASS=LoadTest2026 --summary-export=results\baseline.json k6\load.js

# stress (up to 200 users)
k6 run -e API_USER=loadtest -e API_PASS=LoadTest2026 -e THINK_TIME=0.1 k6\stress.js

# spike (10 to 200 users and back, about 3 minutes)
k6 run -e API_USER=loadtest -e API_PASS=LoadTest2026 -e THINK_TIME=0.1 k6\spike.js

# one endpoint at a time (TARGET: health, get, list, patch)
k6 run -e API_USER=loadtest -e API_PASS=LoadTest2026 -e TARGET=get -e SEED_COUNT=2000 k6\endpoint.js

# Locust
python -m pip install -r locust\requirements.txt
python -m locust -f locust\locustfile.py --headless -u 50 -r 10 -t 60s --host http://localhost:3000 --csv results\locust --html results\locust-report.html
```

Branch comparison (stop any running API first; it starts its own):

```powershell
.\scripts\compare-branches.ps1
```

## Limitations

- One laptop, with the load generators and the API sharing the CPU. Absolute numbers are not portable.
- Run-to-run spread is about 10 to 15%. Absolute throughput also differed by up to 1.8x between sessions on the same code (power mode, background apps), so before/after claims use same-session, alternating runs, except where stated above (the two stress runs, and the one-run-per-side tables).
- The dataset-size experiment, the 10-user cache comparison, the spike run, and the Locust run are single runs per condition.
- Closed workload model: each virtual user waits for its response before sending the next request.
- The cache assumes this API process is the only writer, apart from manual edits to the file, which the modified-time/size check detects.
- Writes still rewrite the whole file synchronously, so write cost still grows with the number of issues. A real database would be the next step.
- `GET /issues` still sorts all matching issues on every call before the page is cut.
- The stress-test p95 target (500 ms) is not met at 200 users.

## Next

- Run the load generator on a separate machine from the API
- Add a performance regression check to CI (a short load test with thresholds)
