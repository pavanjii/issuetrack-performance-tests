# IssueTrack API performance tests (k6)

Load, stress, and throughput tests for [IssueTrack](https://github.com/pavanjii/issuetrack-api), a small Node.js/Express REST API with JWT authentication and JSON-file storage. The tests showed that response time grew with the amount of stored data. That led to two performance changes in the API, and each change was measured.

## Key findings

| Finding | Result |
|---|---|
| Latency grew with data size | `GET /issues/:id`: 6.5 ms average at 50 issues, 16.8 ms at 2,000 (10 users) |
| In-memory cache for the store | `GET /issues/:id` at 2,000 issues: **156 to 693 req/s (about 4.4x)**, median of 3 alternating runs |
| Opt-in pagination (`?limit=`) | `GET /issues` at 500 issues: **368 to 480 req/s (+30%)**, responses about 9x smaller (117 KB to 13 KB), median of 3 alternating runs |
| Stress test up to 200 users | 0% errors, but p95 stayed above the 500 ms target (about 1.9 s before the cache, about 1.2 s after; the two runs are from separate sessions, so the difference is indicative only) |

Method, caveats, and the things that did not help are below.

## Test environment

- Machine: AMD Ryzen 5 5625U (6 cores / 12 threads), 15.3 GB RAM, Windows
- Node.js v22.11.0, k6 v2.4.0
- k6 and the API run on the same machine, so they compete for CPU
- API versions tested ([issuetrack-api](https://github.com/pavanjii/issuetrack-api)):
  - `44d1145`: `master` before the cache was merged (baseline)
  - `perf/store-cache` at `3d4fb65` (in-memory cache)
  - `perf/list-pagination` at `0c6a0e0` (cache plus pagination)
- The API's general rate limit is 100 requests per 15 minutes, which would return `429` after the first 100 requests of any load test. For test runs it is raised through an environment variable (`RATE_LIMIT_GENERAL_MAX=1000000`); the default is unchanged.
- Tests log in as a throwaway `loadtest` account created by `scripts/start-api.ps1` for the local test server only. The API writes to a temporary data file (`DB_PATH`), never to real data.

## What is in this repo

| Path | Purpose |
|---|---|
| `k6/lib/api.js` | Shared helpers: login, auth headers, create issue |
| `k6/smoke.js` | One-iteration functional check: health, auth gate (401 without a token), and the create / list / get / update / delete / get-after-delete lifecycle (12 checks) |
| `k6/load.js` | Baseline mixed workload, 10 users, with thresholds |
| `k6/stress.js` | Same workload, stepped up to 200 users |
| `k6/endpoint.js` | One endpoint at a time (`health`, `get`, `list`, `patch`), no think time, 50 users, for throughput comparisons |
| `scripts/start-api.ps1` | Starts the API in test mode |
| `scripts/compare-branches.ps1` | Alternates API branches, runs `endpoint.js` against each, and prints the median |
| `results/` | Raw k6 summaries and the stress-test HTML reports |

### Workload and thresholds

`load.js` and `stress.js` seed 500 issues (configurable with `SEED_COUNT`), log in once, then each virtual user loops over a mixed workload:

- 70% `GET /issues` (list)
- 20% `GET /issues/:id` (single read)
- 10% write flow: `POST /issues`, `PATCH /issues/:id`, `DELETE /issues/:id` (keeps the dataset size constant)

Requests are tagged per endpoint. Thresholds: p95 below 500 ms per endpoint and an error rate below 1%. Seeded data is removed in teardown.

## Findings

### 1. Latency grew with the size of the data file

Baseline workload, 10 users, 0.5 s think time, before any API changes. Average ms (p95 in brackets); one run per row.

| Issues in file | `GET /issues/:id` | `GET /issues` | `PATCH /issues/:id` | `POST /issues` | `DELETE /issues/:id` |
|---|---|---|---|---|---|
| 50 | 6.5 (8.9) | 7.6 (11.7) | 13.1 (20.0) | 9.8 (15.0) | 9.8 (19.0) |
| 500 | 8.9 (15.0) | 12.8 (29.9) | 18.3 (30.3) | 12.4 (20.4) | 13.0 (24.1) |
| 2,000 | 16.8 (42.0) | 30.7 (57.2) | 35.1 (63.4) | 24.4 (51.3) | 30.0 (57.5) |

Looking up a single issue by ID should cost the same at any size. Instead it grew by about 5 microseconds per stored issue. Calling the store functions directly (no HTTP) shows the same shape:

| Issues | `findById` | `list` | create + remove |
|---|---|---|---|
| 50 | 1.95 ms | 2.21 ms | 9.30 ms |
| 500 | 3.41 ms | 4.24 ms | 12.51 ms |
| 2,000 | 9.45 ms | 14.82 ms | 34.42 ms |

Cause: the store read and parsed the entire JSON file on every request, including single-issue lookups.

### 2. In-memory cache (`perf/store-cache`)

The store keeps the parsed issues in memory and reloads them only when the file's modified time or size changes. Writes still update the file.

**Controlled comparison.** `GET /issues/:id` at 2,000 issues, 50 users, no think time, 30 s per run. `scripts/compare-branches.ps1` alternates the branches, restarting the API each time. Requests per second:

| Version | Run 1 | Run 2 | Run 3 | Median |
|---|---|---|---|---|
| Before cache (`44d1145`) | 156 | 154 | 170 | **156** |
| With cache (`3d4fb65`) | 693 | 663 | 740 | **693** |

The slowest cached run is about 3.9x the fastest uncached run, so the gap is well outside the run-to-run spread (about 10%).

**Baseline workload at 2,000 issues** (10 users, 0.5 s think time; average ms, p95 in brackets; one run per side):

| Endpoint | Before | After |
|---|---|---|
| `GET /issues/:id` | 16.8 (42.0) | 6.5 (17.2) |
| `GET /issues` | 30.7 (57.2) | 23.7 (43.7) |
| `PATCH /issues/:id` | 35.1 (63.4) | 17.4 (31.6) |
| `POST /issues` | 24.4 (51.3) | 15.2 (28.0) |
| `DELETE /issues/:id` | 30.0 (57.5) | 18.1 (39.6) |

All 52 existing API tests pass unchanged.

### 3. Opt-in pagination (`perf/list-pagination`)

`GET /issues` accepts optional `limit` (1 to 100) and `offset`. Without them the response is exactly what it was before, so existing clients are unaffected. With them it returns one page plus `total`, `limit`, and `offset`. Invalid values return `400`.

`GET /issues` at 500 issues, 50 users, no think time, 30 s per run, runs alternated:

| | Run 1 | Run 2 | Run 3 | Median |
|---|---|---|---|---|
| Full list, req/s | 400 | 345 | 368 | **368** |
| `limit=50`, req/s | 486 | 480 | 469 | **480** |

Median time per request: 136 ms (full) vs 104 ms (`limit=50`). Median p95: 194 ms vs 146 ms. Response size: about 117 KB vs about 13 KB.

A 9x smaller response gave +30% throughput, so most of the remaining cost is elsewhere. Every request still pays for authentication, the rate limiter, filtering, and sorting all matching issues before the page is cut. k6 also shares the CPU with the API and has to receive about 1.3 GB per full-list run, which probably makes the full-list result slightly slower than the server alone would be, so the gain is likely a little overstated. This branch adds 14 tests (66 in total, all passing), with 100% line and branch coverage on the issues controller.

### 4. Stress test up to 200 users

`stress.js`: 25, 50, 100, then 200 users, 0.1 s think time, 500 seeded issues, mixed workload.

| | Before cache | After cache |
|---|---|---|
| Errors | 0% | 0% |
| Average response time | 745 ms | 450 ms |
| p95 | about 1.87 s | about 1.22 s |
| Requests completed (4.5 min) | 28,656 | 44,295 |

Both runs failed the p95 < 500 ms threshold on every endpoint. The API never returned errors; it queued requests and got slower. All endpoints slowed by the same amount, which is the signature of a single-threaded server running out of capacity. **These two runs were taken in separate sessions, so the before/after difference is indicative only.**

Single-endpoint ceilings measured back-to-back in one session on the cache branch (500 issues, 50 users, no think time): `/health` about 2,880 req/s, `GET /issues/:id` about 645 req/s, `GET /issues` (full list) about 318 req/s.

### 5. What did not help

- **Removing the cache's file-status check.** A temporary experiment skipped the modified-time/size check on every read. Mixed workload at 100 users: 167 req/s with the check, 154 req/s without it, with similar p95 (about 610 to 640 ms). No improvement, so the check stays.
- **Profiling.** The Node.js profiler (`--prof`) under load put about 97% of samples in Node's native code and the operating system, and under 3% in JavaScript. There was no single JavaScript hotspot to fix.

## Reproduce

Requires k6 v2.x, Node.js 22, PowerShell, and a clone of [issuetrack-api](https://github.com/pavanjii/issuetrack-api). The scripts default to the author's folder paths; pass `-ApiPath` (and `-K6Dir` for the comparison script) or edit the defaults.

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

# one endpoint at a time (TARGET: health, get, list, patch)
k6 run -e API_USER=loadtest -e API_PASS=LoadTest2026 -e TARGET=get -e SEED_COUNT=2000 k6\endpoint.js
```

Branch comparison (stop any running API first; it starts its own):

```powershell
.\scripts\compare-branches.ps1
```

## Limitations

- One laptop, with k6 and the API sharing the CPU. Absolute numbers are not portable.
- Run-to-run spread is about 10 to 15%. Absolute throughput also differed by up to 1.8x between sessions on the same code (power mode, background apps), so before/after claims use same-session, alternating runs, except where stated above (the two stress runs, and the one-run-per-side tables).
- The dataset-size experiment and the 10-user cache comparison are single runs per condition.
- Closed workload model: each virtual user waits for its response before sending the next request.
- The cache assumes this API process is the only writer, apart from manual edits to the file, which the modified-time/size check detects.
- Writes still rewrite the whole file synchronously, so write cost still grows with the number of issues. A real database would be the next step.
- `GET /issues` still sorts all matching issues on every call before the page is cut.
- The stress-test p95 target (500 ms) is not met.

## Not yet done

- Spike test
- Locust scenario
- CI: running the smoke test in GitHub Actions
- Charts embedded in this README (the stress HTML reports are in `results/`)
