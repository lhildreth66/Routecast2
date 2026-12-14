# Shared backend change plan | 14 December 2026

**Hold. No rollout authorized.** This is a review of existing commits only. No new server changes, builds, sends, deployments, merges or production probes were made in this audit. These endpoints serve older Android and iPhone clients too. Before a rollout require explicit shared-service approval and compatible responses for both, or a separately reviewed Android-only versioned opt-in.

## Candidate and preflight

1. Release owner records the current healthy service revision, immutable artifact identifier, config references, worker and cron revisions, baseline error rate, p95 latency, alert counts and provider failure rates. Verify the artifact can be restored. Do not copy secrets. Current live revision and settings are unverified.
2. Review `git diff 59f862e c3fe22f -- backend` against that revision. Isolate the backend paths on a separate candidate from the verified deployed revision. Avoid cherry-picking mixed client commits. Runtime paths under backend are common/features.py, providers/real_providers.py, server.py and services/alert_dedupe.py. Include the six changed test files. No migration is included.
3. Confirm effective deploy triggers with the operator. render.yaml declares autoDeploy for API and web. Keep automatic triggers paused under change control before updating any watched revision. Exclude web, cron, other workers, billing and dashboard changes. Verify Python 3.11, backend root, dependency pins, environment references and `uvicorn server:app --host 0.0.0.0 --port $PORT`. Require approval for any build or environment change.
4. QA uses disposable data and recorded provider responses with outbound messaging, paid calls and production access disabled. Compare success and error JSON to the last good revision. Replay legacy client requests as well as Android cases. Review additive flags and changed error codes with client owners.

## Regressions required before promotion

| Source commit | Cases and pass conditions |
|---|---|
|90ce3401, 31b2b667|POST /api/truck-restrictions/search at 25 and 100 mi. Exercise feature config, height, weight, width and hazmat tags. Verify primary success, timeout then mirror success, valid empty and total failure. No 500, false clearance or silently incomplete data.|
|a547edcf|POST /api/dump-stations/search at each supported radius. Assert valid empty vs unavailable, fallback, bounded retries and 503 on exhausted providers.|
|9fb58eca|Replay a route across Gregson, an adjacent route and missing height. Check enabled, succeeded and alert fields independently for skipped, failed, clear and hazard cases. Reject incomplete provider data before declaring success.|
|2aeb3f41|GET /api/route/weather/alerts/{route_id}. Collapse genuine duplicates across sources while retaining separate locations, effective times, updates, severity escalation and sparse distinct hazards. Verify repeat reads and expired routes.|
|d55d68f9|Test short positive distances and true zero. Inspect encoded intersection ampersands and reserved characters. Compare a recorded response and route geometry against the intended crossing.|

From repository root in PowerShell with the test environment active, run both commands.

```powershell
$env:PYTHONPATH = 'backend'
$env:PYTEST_DISABLE_PLUGIN_AUTOLOAD = '1'
python -m pytest -p pytest_asyncio.plugin -p anyio.pytest_plugin -q --tb=short --disable-warnings backend/test_truck_restrictions.py backend/test_bridge_check_status_endpoint.py backend/test_bridge_height_service.py backend/test_dump_stations.py backend/test_alert_dedupe.py backend/test_geocode_url_encoding.py backend/test_route_distance_rounding.py backend/test_route_alerts_endpoint.py
python -m pytest -p pytest_asyncio.plugin -p anyio.pytest_plugin -q --tb=short --disable-warnings backend
```

Targeted run passed 64 tests on 3.11.18. Full suite with pytest 9.0.2 passed 772 and failed 12 on each of 3.11.18 and 3.12.16. No test selection on full runs. Windows wheel-only setup omitted source-only pywebpush 1.14.0 and ancillary tools including jq, s5cmd and lint/type tools. The resolver flagged yanked numpy 2.4.0. Repeat with exact approved deployment dependencies before release.

## Unresolved failures and risks

- Three cell probability cases at 3, 8 and 25 km yield about 0.740, 0.576 and 0.250 with no obstruction. Each clears its implemented threshold (0.65, 0.45 and 0.22), while tests expect a lower band. Reconcile model assumptions with measured data before changing either side. Android avoids simulated reception.
- Six alert worker failures are in unchanged worker/test paths. One fake matcher misses heartbeat query operators including $and, $gt and $exists. Two fakes reject limit=200. Three lack has_sent_recent_alert and caught exceptions skip candidates. An isolated stub restored one candidate from zero to one. Update test doubles in a separately authorized change, then exercise real six-hour suppression, cross-source dedupe, timeout, escalation, hourly cap and tornado exceptions. Review run_label use before initialization in the web subscription log path. No live messages sent.
- Three portal billing failures were left outside this investigation. Require owner disposition before promotion.
- Mocked HTTP 200 error-only and partial remark responses could yield an empty result on the first call. Bridge lookup defaults absent elements to an empty list. Truck and dump fallback can stop on parsed JSON. Require a valid complete elements array, reject error/timeout remarks and malformed payloads, retry within one deadline and surface unavailable on exhaustion. Two 45-second waits can exceed a 50-second client budget.
- A probe found identical content keys for distinct sparse alerts with differing descriptions. Add a negative collision test and retain distinct IDs when context is insufficient. The 64 passing tests do not cover every case above.

## Approved rollout and rollback procedure

1. Require all gates above, QA evidence, named operator and rollback owner, separate approval for each environment and a verified previous artifact. Exercise restoration in an isolated environment first. If isolation or rollback is unavailable, stop.
2. After approval, promote the pinned API artifact only. Use an existing isolated canary if available. Check GET /api/health, response schema and safe synthetic fixtures. Compare errors, latency, empty results, provider fallbacks and alert counts with baseline at 5, 15 and 60 minutes. No live push or billable probes. Expand only after review.
3. Immediately halt promotion for false clearance, lost or duplicated distinct warnings, incompatible legacy responses, health failure or sustained regression against agreed baseline limits. Keep automatic deployment paused. Operator restores the last healthy API artifact and matching config references, without redeploying other services. Do not reset Git, replay notifications or roll back the database.
4. Recheck health, prior schemas, fixture cases and metrics. Inspect stale cached route results and dedupe state. Let affected entries expire or obtain approval for narrowly scoped invalidation. Record time, revisions, symptoms and recovery. Resume triggers only after the watched revision is safe and the release owner approves.
