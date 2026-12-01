"""Locust version of the IssueTrack workload (same mix as k6/load.js).

70% list issues, 20% read one issue, 10% write flow (create, update, delete).
Logs in once and seeds issues before the test; removes them afterwards.
Pass/fail: failure rate below 1% and p95 below 500 ms (the same targets as k6).

Run (the API must be running; --host is required):
    python -m locust -f locust/locustfile.py --headless -u 50 -r 10 -t 60s \
        --host http://localhost:3000 --csv results/locust --html results/locust-report.html
"""
import os
import random

import requests
from locust import HttpUser, between, events, task

API_USER = os.environ.get("API_USER", "loadtest")
API_PASS = os.environ.get("API_PASS", "LoadTest2026")
SEED_COUNT = int(os.environ.get("SEED_COUNT", "500"))

state = {"token": None, "ids": []}


def auth_headers():
    return {"Authorization": f"Bearer {state['token']}"}


@events.test_start.add_listener
def seed_data(environment, **kwargs):
    host = environment.host
    if not host:
        raise RuntimeError("Pass --host, for example --host http://localhost:3000")

    login = requests.post(
        f"{host}/auth/token",
        json={"username": API_USER, "password": API_PASS},
        timeout=30,
    )
    login.raise_for_status()
    state["token"] = login.json()["token"]

    state["ids"] = []
    for i in range(SEED_COUNT):
        res = requests.post(
            f"{host}/issues",
            json={"title": f"seed issue {i}", "description": "created by locust", "service": "locust-seed"},
            headers=auth_headers(),
            timeout=30,
        )
        res.raise_for_status()
        state["ids"].append(res.json()["id"])
    print(f"Seeded {len(state['ids'])} issues")


@events.test_stop.add_listener
def remove_seed_data(environment, **kwargs):
    host = environment.host
    for issue_id in state["ids"]:
        requests.delete(f"{host}/issues/{issue_id}", headers=auth_headers(), timeout=30)
    print(f"Removed {len(state['ids'])} seeded issues")
    state["ids"] = []


@events.quitting.add_listener
def check_thresholds(environment, **kwargs):
    total = environment.stats.total
    p95 = total.get_response_time_percentile(0.95)
    fail_ratio = total.fail_ratio
    print(f"Requests: {total.num_requests}, failure ratio: {fail_ratio:.2%}, p95: {p95:.0f} ms")
    if fail_ratio > 0.01 or p95 > 500:
        print("Thresholds NOT met (failure ratio < 1% and p95 < 500 ms)")
        environment.process_exit_code = 1
    else:
        print("Thresholds met (failure ratio < 1% and p95 < 500 ms)")
        environment.process_exit_code = 0


class IssueTrackUser(HttpUser):
    wait_time = between(0.4, 0.6)

    @task(7)
    def list_issues(self):
        self.client.get("/issues", headers=auth_headers(), name="GET /issues")

    @task(2)
    def read_issue(self):
        issue_id = random.choice(state["ids"])
        self.client.get(f"/issues/{issue_id}", headers=auth_headers(), name="GET /issues/[id]")

    @task(1)
    def write_flow(self):
        with self.client.post(
            "/issues",
            json={"title": "locust issue", "description": "created by locust", "service": "locust"},
            headers=auth_headers(),
            name="POST /issues",
            catch_response=True,
        ) as res:
            if res.status_code != 201:
                res.failure(f"create returned {res.status_code}")
                return
            issue_id = res.json()["id"]

        self.client.patch(
            f"/issues/{issue_id}",
            json={"title": "locust issue (updated)"},
            headers=auth_headers(),
            name="PATCH /issues/[id]",
        )
        self.client.delete(f"/issues/{issue_id}", headers=auth_headers(), name="DELETE /issues/[id]")
