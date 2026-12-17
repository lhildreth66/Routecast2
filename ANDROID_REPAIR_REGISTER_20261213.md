# Android Repair Register — Dec 13, 2026 testing round (73 items)

Branch: `routecast/android-repair-20261213` (base: `android-v1.0.179` / 59f862eb)
Backup: `backup/android-pre-repair-20261213`
Status values: FIXED | FIXED+TESTED | TESTED | PARTIAL | PENDING | BLOCKED | NOT STARTED

This file is the canonical register (supersedes the copy in the Copilot
memory-tool directory, which is stale as of commits 9fb58eca / a547edcf).

## Recovery and release-candidate checkpoint · 2026-12-17

First run with a real checkout and frozen dependencies since Dec 14 (Node 20.19.4 = EAS
Android pin, Yarn 1.22.22 frozen lockfile, Python 3.11.15).
- Branch heads verified: repair 0ada3bc (2 doc commits past f5d82cd8; 64 commits past
  android-v1.0.179 / 59f862e), backend safety 134bdcc (18 [BACKEND] commits off 0cd91b18,
  not merged), backup 9cb01b5 (pre-repair, = routecast/android-api36-sdk54).
- TypeScript: 0 errors (was 21). Last error fixed: User type lacked created_at, which
  /api/auth/me already returns (type-only, no runtime change).
- Jest: 670/671. Only billingGuards verifySuccessRoute fails; source unchanged since May 2026
  and identical in production 1.0.179 (billing, out of scope).
- Backend on repair head: 772/784, same 12 baseline failures. Backend safety branch:
  820/823 after aligning test_worker_dedupes_and_applies_band_filter with the existing
  60-minute anti-spam cooldown (prior send moved to 90 min ago, still inside 6 h dedupe).
  Remaining 3 = Stripe portal tests (billing, out of scope).
- Production backend (api.routecastweather.com/openapi.json, read 2026-12-17) does NOT
  include bridge_check_succeeded / bridge_alerts_enabled: none of the backend repairs are
  deployed. Android 1.0.180 degrades safely: amber "Clearance not confirmed" instead of a
  false All Clear; real bridge_clearance_alerts still shown. Truck-restriction and dump-station
  server errors persist until the backend is deployed; Android shows the error, not "no
  restrictions".
- Release candidate: 1.0.180 / versionCode 252 via scripts/bump-version.sh. Native android/
  is identical to android-v1.0.179 and no dependency or lockfile changes: JS-only release,
  same EAS remote signing path that produced 1.0.179. 252 never committed before; Play
  Console and EAS credentials not checkable from here (owner to confirm).
- Owner decision 2026-12-17: nationwide weigh-station coverage (47–49) does NOT block the
  Play release; stays PARTIAL as post-release work. Android-only scope; iOS later.

## Release audit · 2026-12-14 · HOLD

- [Android release audit and free source findings](docs/ANDROID_RELEASE_AUDIT_20261214.md)
- [One-build physical checklist covering 1–73](docs/ANDROID_PHYSICAL_CHECKLIST_20261214.md)
- [Separate backend regression and rollback plan](docs/BACKEND_DEPLOYMENT_PLAN_20261214.md)

Rechecked all nine partial items. The status totals below are unchanged. Android
now includes a dated offline California inventory (53 points, 52 route numbers)
and official weigh, parking and service directories. The snapshot cannot establish
national coverage, operating status or bypass. Carrier reception, campsite field
conditions, parking terms, commercial capability and intersection results remain
subject to the evidence limits in the audit.

Restored non-Android legacy behavior in bridge and truck panels. Android treats
unconfirmed results conservatively. Added platform, source and inventory tests.
Jest passed 668/669 (existing billing guard failure). TypeScript reproduced the
same 21 diagnostics as the base using the branch lockfile. Backend passed 772/784
on each Python version and 64/64 targeted tests. Nine non-billing failures and
provider error risks are documented in the separate plan. No backend or billing
edits in this audit. Physical checks, builds and deployment remain outstanding.

## Earlier Android checkpoint · 2026-12-14 · review completed through item 73

All 73 items have been reviewed. The numbered entries below are current.
- 51 FIXED+TESTED and 4 TESTED. Tests include mocked providers and model checks.
- 9 FIXED with layout or device verification outstanding (4, 17, 18, 40–42, 46, 64, 71).
- 9 PARTIAL (36, 44, 47–49, 52, 53, 55, 67). No untouched items.
- No device or configured emulator was available. In particular, verify GPS speed,
  notification taps in all app states, checklist restart, map coverage, font scaling
  and both Android navigation modes before treating these as device-tested.

Frontend Jest in band, same isolated setup as the GPS checkpoint: **655 passed,
1 failed** vs 583 passed, 1 failed at 5223358. All 72 additional tests passed.
Only the existing off-limits billingGuards verifySuccessRoute test failed.
TypeScript comparison: same 17 diagnostics with local dependencies, no new errors.
No shared backend, iPhone, dashboard or billing edits in this pass. No builds,
deployments, paid calls or main merge. The backend suite was not rerun.

### Verification and remaining work

- **38–44** Automatic mode now shows the range of possible scores as soon as
  at least one factor is known. The range uses the model extrema for unanswered
  fields. All six are required for a single score. The actual Android parser
  processed a [Durham NWS grid](https://api.weather.gov/points/35.9991,-78.9101)
  and mapped ways from a direct OSM read within 200 m, giving a 32–82 range at
  test time. The app's Overpass path still needs a successful device test.
  Do not treat nearby roads or trees as measurements of access or canopy.
- **73** Render tests verified the selected warning expands, the original message
  stays visible and expired route context never displays All Clear. No live push sent.
- **36, 47–49, 52–53, 55** Coverage, live station status, national completeness,
  hours, parking policies and commercial services need reliable provider evidence.
  A mapped name, nearby tower or map search result is insufficient to confirm them.
- **59, 65, 67** See the real road records below. End-to-end Overpass results and
  the paid geocoder's returned intersection pin remain unverified.

### Checkpoint commits on the repair branch

d006a7c Campsite Index · 7dd1266 notification navigation · c90f52d planning
and checklist · 1550f04 solar, wind and dump finder · b85dcfc route entry and
vehicle height · a4f19da connectivity · 313b58a truck directory and restrictions

### Android Campsite Index (38–44)

The shared auto endpoint calls undefined _fetch_wind_data and _fetch_terrain_data.
Android bypasses it. Explicit lookup sends the selected point directly to existing
NWS and OSM Overpass providers. The NWS grid supplies forecast gusts. Nearby mapped
trees and road classes are editable estimates. Each lookup can fail independently.
Slope, actual signal and road passability require observations. Never substitute
the old default scores on error. The complete index needs all six inputs.
Local scoring follows campsite_index_service.py with percentage inputs. Ten Jest
cases pass with fixtures, including units, validity, weights and partial failures.
No additional TypeScript diagnostics. Check live coverage, insets, dark theme,
large text and 3-button navigation on Android. No shared server edits.

### Android route notification taps (73)

Mounted a response listener after Android navigation and existing session guards
are ready. Handles single, summary and legacy route alerts, including the saved
cold-start response. Show original content even when route context has expired.
Prioritize and expand the matching live alert. Never show All Clear for a missing
notification context. Seven mocked Jest tests passed. Verify actual foreground,
background and terminated taps on a signed-in phone. No delivery changes.

### Android checklist, propane and water planning (1–4, 8, 17–24)

Checklist edits persist per signed-in user on the device. Reset clears checkmarks
and retains custom entries and deletions. Propane uses bounded controls with
a separate furnace switch. Water preserves the existing access check and now
computes the fresh draw from drinking, cooking, sinks, flushing and showers.
Adjustable assumptions start at four minutes of running water and 1.5 gal/min.
Current fills, separate weekly shower counts and tank limits affect the result.
17 Jest cases passed. Verify restart, insets, Back and actual tank inputs on Android.

### Android sun hours, wind compass and dump errors (13–16, 25–29)

Rendered the existing 503 detail in a finder test. Solar now uses the project
clear-sky geometry locally, with zero in polar night, 23% loss at 77% retention,
short labels and the shared GPS place display. No live irradiance claim.
Wind uses the selected point for an explicit NWS grid lookup. Bearings indicate
where wind comes from. No invented terrain or fixed reduction percentages.
11 new tests pass. Verify live NWS coverage and screen layout on a phone.

### Android Home route recovery and measured vehicle height (69–72)

Use signed-in history, clear stale GPS and stops, and return to the form.
Favorites now have a Save action. Android keeps them on-device per account because
the existing server favorites collection is global. Legacy unscoped caches remain
untouched and are not imported automatically. Height is required in truck mode
and converted to decimal feet without silently falling back to 13.6.
24 Home and GPS-origin tests passed. Verify scrolling, wrapping and restart.

### Android connectivity evidence and limits (30–37)

Starlink lookup uses the selected location for mapped obstacles within 75 m.
Four compass sectors and overhead are assessed on site. No outage prediction.
Cellular lookup measures great-circle distance only to explicitly tagged mobile
sites for the chosen operator within 10 km. Missing records mean unknown.
Four new fixture tests passed. Verify real operator tags and map links on Android.
- [USGS EPQS](https://www.usgs.gov/faqs/how-accurate-are-elevations-generated-elevation-point-query-service-national-map)
  provides interpolated terrain height. One point cannot establish obstruction
  without a path profile, antenna height and a confirmed serving site.
- [FCC downloads](https://help.bdc.fcc.gov/hc/en-us/articles/43909220634651-How-to-Download-Mobile-Broadband-Coverage-Data-from-the-FCC-s-National-Broadband-Map-Step-by-Step-Instructions)
  provide carrier coverage datasets. [Modeled coverage](https://help.bdc.fcc.gov/hc/en-us/articles/13532984820379-What-s-on-the-National-Broadband-Map)
  is not measured bars. No local coverage dataset or validated signal model was
  found. Link to FCC and carrier maps instead of reporting simulated probabilities.

### Android truck directory, restrictions and mapping checks (45–56, 59, 65, 67)

Truck cards suppress repeated names and unsupported amenities. The provider sends
generic repair/wash labels, so Android filters wash names and flags unverified
capacity. Service filters depend on the returned candidates. Parking shows the
returned address. Optional exact-name OpenStreetMap lookups use facility coordinates
within 100 m for fees, reservations, listed hours and access when available.
The server limits weigh stations to ten, biases search to 50 km and has no live
status. Android discloses limitations and no longer offers bypass assurances.
12 truck tests pass, including malformed results and separate limits on one road.

Direct public OSM map reads succeeded where Overpass timed out or returned a
database error. Ran the unmodified server tag loop in isolation using actual
OSM ways and derived centers. [Fort McHenry](https://www.openstreetmap.org/way/23014443)
exercised weight, height, width and hazmat. [Rotherhithe](https://www.openstreetmap.org/way/2815677)
exercised truck ban, height and width. [Gregson](https://www.openstreetmap.org/way/165260269)
returned 12 ft 4 in. These are parser checks, not current legal limits or trip clearance.
For item 67 the crossing of Gregson and W Main is [node 170521526](https://www.openstreetmap.org/node/170521526)
at 36.0000264, -78.9092505, distinct from the bridge. Compare the Android pin
to this reference. Paid geocoder and live commercial searches were not called.

## Earlier checkpoint (2026-12-14) — Android GPS, commit 1e7fc958

Items 5, 6, 7, 9 and 10 are implemented and tested with simulated location providers.
Physical Android checks remain open. The Dec 13 report below is historical.
Updated tally (73): 16 fixed/tested, 1 fixed awaiting phone check (64), 2 partial
(13, 67), 1 blocked (59), 53 not started (1–4, 8, 14–56, 69–73).

- All six foreground request paths now use frontend/lib/deviceLocation.ts. This covers
  the shared search hook (15 screens), Free Camping, Terrain Shade, Android route
  origin, radar and LocationDisplay. Other platforms forward their original Expo calls.
- Android rechecks foreground permission on each tap, sharing simultaneous prompts.
  After permission, reuse a valid in-memory or OS fix up to 15 seconds old with
  reported accuracy of 100 m or better. The OS lookup gets 0.5 s, then balanced and
  high accuracy watches get 4 s and 5 s. Concurrent callers share the work. Stop
  watches on completion or timeout. Approximate-only permission may yield no suitable
  fix. The 9.5 s timer budget excludes permission and is not a measured device latency.
- GPS rows wrap and show six decimal places. Native reverse geocoding adds a city
  (or subregion) and region when available without blocking coordinates. Free Camping
  no longer presents hardcoded defaults as GPS. Terrain Shade now exposes refresh
  on first open. Manual location labels and the route origin sentinel are preserved.
- Local frontend Jest, in band: 572 passed / 1 failed at 5a049fa, 583 passed / 1 failed
  after repair. All 11 new tests passed, including the rendered finder row. The same
  billingGuards verifySuccessRoute failure remains off-limits. Used existing local
  dependencies with React and react-test-renderer 19.1.0 isolated outside the repo.
  Local TypeScript comparison found the same 17 diagnostics before and after, none
  in changed files. No backend changes, builds or deployments.
- Phone checks: time cold and warm starts across two finders, try denied permission,
  approximate-only access, GPS off and retry, check movement after cache expiry,
  verify small-screen/large-text wrapping and offline fallback, then check route
  origin and radar centering. No phone timings or live geocoder results claimed.

See the latest checkpoints above for subsequent repairs.

## Historical end-of-day status (2026-12-13)

Branch: `routecast/android-repair-20261213` (base: android-v1.0.179 / 59f862eb). Backup branch:
`backup/android-pre-repair-20261213`. Android only: no iOS, RevenueCat, TestFlight, Google Play
billing or dashboard files touched. No builds or deployments were run.

### Tally (73 numbered items)
- Fixed and tested (11): 11, 12, 57, 58, 60, 61, 62, 63, 65 (mocked real-world data), 66, 68
- Fixed, needs a phone check (1): 64
- Partial (2): 13 (backend message done, frontend display unchecked), 67 (encoding fixed, intersection
  resolution unverified: no Mapbox token here)
- Pending verification / blocked (1): 59 (this Codespace's IP is banned by overpass-api.de)
- Not started (58): 1-10, 14-56, 69-73 (except 11, 12, 13 above)
- Also done, not numbered: frontend `npm test` was a no-op placeholder; now runs jest (52c00785)

### Test results (end of day)
- Backend (`python -m pytest backend`, run from the repo root): 772 passed, 12 failed.
- Frontend (`npm test` in frontend/): 572 passed, 1 failed.
- Every failure predates this work and is unchanged from the start-of-day baseline:
  - connectivity_prediction_service: 3 cell-bars mapping tests (relevant to items 34-37)
  - route_alerts / route_alerts_worker: 6 push-alert worker tests (relevant to item 73)
  - subscription_portal_endpoint: 3 Stripe billing tests (OFF-LIMITS, do not touch)
  - frontend billingGuards: 1 verifySuccessRoute test (OFF-LIMITS, billing)
- Also pre-existing: tsc TS2322 in route.tsx, Ionicons name="truck" is not a valid icon name.
- Note: pytest disables the in-memory caches, so test_route_alerts_endpoint.py's shape test never
  loads route context; new endpoint tests patch get_route_context_async directly.

### Commits made on this branch (oldest first)
52c00785 npm test fix | 90ce3401, 31b2b667 truck restrictions (57, 58, 60) | 9fb58eca bridge
clearance (61, 65, 68) | a547edcf dump stations (11, 12) | 0d5bd45f register | 2aeb3f41 [BACKEND]
alert dedupe (62) | 96ae7362 alerts frontend (62-64) | 75313a67 register | d55d68f9 [BACKEND] distance
rounding + geocode encoding (66, 67) | 8dc59596 distance formatting (66) | e655b76d register

### Needs YOUR approval before it reaches customers
- The backend is shared and NOT deployed. Backend-touching commits: 90ce3401, 31b2b667, 9fb58eca,
  a547edcf, 2aeb3f41, d55d68f9. Until the backend is deployed, none of those fixes (including the
  truck-restrictions and dump-station 500s) change what the app does. They will also reach iOS
  clients once deployed (bug fixes only; no iOS code touched).
- No Expo/EAS build has been run. Frontend fixes need a new Android build to reach phones.

### Manual Android phone tests still owed (after a build/deploy)
64 Weather Alerts header clears the status bar | 63 identical alerts show one color | 62 no repeated
alert cards | 66 a very short route shows feet or tenths, not 0 mi | 67 enter the Gregson St
Durham intersection as origin and check the pin | 61 a failed bridge check shows the amber "could not
be verified" message, never green | 57/58/11 truck restrictions and dump stations load (needs the
backend deployed)

### Original GPS plan (completed 2026-12-14)
Start item 5 (GPS delays of up to 25 s), then 6, 7, 9, 10 as one GPS group:
- Find every place the frontend requests device location (search frontend/app for
   getCurrentPositionAsync, getLastKnownPositionAsync, requestForegroundPermissionsAsync).
   No investigation of this has been done yet.
- Write failing tests for a shared location helper first (reuse a recent accurate fix, timeout,
   retry, no duplicate in-flight request), then wire it in Android-gated.
After the GPS group: 38 and 39 (Campsite Index Automatic mode, a server failure), then 73 (push
notification tap does not open the alert), then the remaining items in register order, keeping the
priority: critical safety, server failures, inaccurate calculations, GPS, notifications.
Working rules: backend changes in separate `[BACKEND]` commits; failing test before each fix;
update this register and push at each checkpoint.

## Baseline (before any changes)
- Frontend tests: 541 passed / 1 pre-existing failure (billingGuards — billing, off-limits) / 542 total.
  `frontend/package.json` "test" script was a NO-OP placeholder — FIXED to
  `jest --watchAll=false` (commit 52c00785).
- Backend tests: 744 passed / 12 pre-existing failures (connectivity_prediction_service x3,
  route_alerts/route_alerts_worker x6, subscription_portal_endpoint x3 [billing, off-limits]).
  Re-confirmed 2026-12-13 after session recovery: 757 passed / same 12 failures.

## Register
1. Camp Prep Checklist progress resets to zero - FIXED+TESTED
2. Camp Prep persist custom items/checked/deletions - FIXED+TESTED
3. Camp Prep Reset Checklist button - FIXED+TESTED
4. Camp Prep clipped heading - FIXED (phone check pending)
5. GPS intermittent delays up to 25s - FIXED+TESTED (1e7fc958, phone checks above).
6. GPS reuse recent accurate coords across features - FIXED+TESTED (1e7fc958, phone checks above).
7. GPS timeouts/retry/dedupe - FIXED+TESTED (1e7fc958, phone checks above).
8. Propane calculator input validation - FIXED+TESTED (stepper limits)
9. GPS truncated coordinates - FIXED+TESTED (1e7fc958, phone checks above).
10. GPS display city/state - FIXED+TESTED (1e7fc958, phone checks above).
11. Dump Station HTTP 500 at every radius - FIXED+TESTED (commit a547edcf).
    Root cause: outer handler only caught httpx.HTTPError; JSON-decode failures from
    mirrors returning HTML error pages propagated as unhandled 500s. Broadened handler
    (503 + friendly message) and switched to shared 4-mirror OVERPASS_URLS list.
12. Dump Station mapping provider fallback - FIXED+TESTED (commit a547edcf, see item 11).
13. Dump Station error messages - FIXED+TESTED
    Backend a547edcf. Frontend 503 detail verified by rendered test 1550f04.
14. Solar Forecast shorten appliance names (12V Fridge) - FIXED+TESTED
15. Solar Forecast city/state display - FIXED+TESTED
16. Solar Forecast verify peak sunlight calc - FIXED+TESTED
17. Propane Planner status bar overlap - FIXED (phone check pending)
18. Propane Planner missing Back button - FIXED (phone check pending)
19. Propane Planner furnace-off option - FIXED+TESTED
20. Water Planning fresh water calc (gray/black inclusion) - FIXED+TESTED
21. Water Planning realistic shower gallons - FIXED+TESTED
22. Water Planning current tank fill levels - FIXED+TESTED
23. Water Planning shower duration/showers per person - FIXED+TESTED
24. Water Planning per-tank capacity/remaining days - FIXED+TESTED
25. Wind Shelter compass direction bug (270=west) - FIXED+TESTED (live forecast pending)
26. Wind Shelter use GPS location - FIXED+TESTED (live forecast pending)
27. Wind Shelter auto local wind conditions - FIXED+TESTED (live forecast pending)
28. Wind Shelter visual compass - FIXED+TESTED (live forecast pending)
29. Wind Shelter verify shelter/wind-reduction calc, no fabricated terrain - FIXED+TESTED (live forecast pending)
30. Starlink GPS functionality (ignores coords) - FIXED+TESTED (map coverage unverified)
31. Starlink obstruction methodology (not south-only) - FIXED+TESTED (map coverage unverified)
32. Starlink simplify canopy/obstruction inputs - FIXED+TESTED (map coverage unverified)
33. Starlink actionable recs + disclose limitations - FIXED+TESTED (map coverage unverified)
34. Cellular replace simulated tower distances - FIXED+TESTED (map coverage unverified)
35. Cellular investigate real terrain elevation data - TESTED (source investigation below)
36. Cellular carrier-specific predictions - PARTIAL (carrier maps and site matching, no signal prediction)
37. Cellular investigate free FCC coverage data - TESTED (source investigation below)
38. Campsite Index Automatic mode server failure - FIXED+TESTED (Android fallback, device verification pending)
39. Campsite Index independent error handling per source - FIXED+TESTED (Android fallback, device verification pending)
40. Campsite Index Back button overlaps status bar - FIXED (phone check pending)
41. Campsite Index bottom nav overlap - FIXED (phone check pending)
42. Campsite Index match dark theme - FIXED (phone check pending)
43. Campsite Index simplify manual inputs - FIXED+TESTED
44. Campsite Index verify auto data sources/scoring - PARTIAL (model and real data tested, app provider path pending)
45. Truck Stops remove duplicate business names - FIXED+TESTED
46. Truck Stops bottom nav overlap - FIXED (phone check pending)
47. Weigh Stations reliable operating status - PARTIAL (state directories added, no verified live status feed)
48. Weigh Stations improve names/highway ID - PARTIAL (Caltrans route and direction added, other states depend on mapped names)
49. Weigh Stations verify location completeness - PARTIAL (53 California points added, national completeness unknown)
50. Weigh Stations commercial nav disclaimer - FIXED+TESTED
51. Truck Parking street addresses - FIXED+TESTED
52. Truck Parking free vs paid - PARTIAL (optional matching map data, confirmation required)
53. Truck Parking reservation requirements - PARTIAL (optional matching map data, confirmation required)
54. Truck Services filter passenger car washes - FIXED+TESTED
55. Truck Services verify commercial capability - PARTIAL (optional matching map data, confirmation required)
56. Truck Services add repair/tire/wash/CAT scale filters - FIXED+TESTED
57. [CRITICAL] Truck Restrictions HTTP 500 at 25/100mi - FIXED+TESTED (commit 90ce3401).
    Root cause: TRUCK_RESTRICTIONS constant referenced but never defined -> guaranteed
    NameError -> unhandled 500 on every single call regardless of radius. Added the
    constant to common/features.py + import. 4 real tests (confirmed via git stash they
    fail pre-fix).
58. [CRITICAL] Truck Restrictions provider fallback - FIXED+TESTED (commit 31b2b667).
    Single hardcoded Overpass URL -> now tries all 4 mirrors in existing OVERPASS_URLS
    list (same pattern as Last Chance endpoint). Test proves fallback actually used.
59. [CRITICAL] Truck Restrictions verify h/w/w/hazmat - TESTED with live-source tags through the existing parser (see Dec 14 notes). End-to-end lookup pending.
60. [CRITICAL] Truck Restrictions never show unavailable as unrestricted - FIXED+TESTED
    (commit 31b2b667). Frontend ignored backend's `message` field and always showed
    "No truck restrictions found" for an empty list, even on failure. Extracted
    getTruckRestrictionsResultMessage() pure helper, backend message now takes priority.
61. [CRITICAL] Bridge/Weather fix misleading All Clear - FIXED+TESTED (commit 9fb58eca).
    Backend computed bridge_check_succeeded but never returned it; empty alerts looked
    identical whether confirmed-clear or check-never-completed. Added
    bridge_check_succeeded + bridge_alerts_enabled to RouteWeatherResponse; frontend
    getBridgeClearanceDisplayState() (pure, tested) with 4 explicit states; amber
    "Clearance Could Not Be Verified" replaces green All Clear on failed checks.
62. [CRITICAL] Bridge/Weather eliminate duplicate alerts - FIXED+TESTED.
    BACKEND commit 2aeb3f41 (shared backend; needs its own deploy approval). Root causes:
    (a) server.py gave an id-less NWS feature a random uuid4 per fetch, so the same alert at
    several route points never matched; (b) NWS re-issues the same alert under a new id and
    id-only dedupe showed both. New services/alert_dedupe.py content key (event, area, onset,
    expiry, sender) + deterministic fallback id. A different area/onset/expiry is kept as a
    separate card (never hides a distinct hazard). Endpoint-level test confirmed failing
    pre-fix. FRONTEND (Android-gated): dedupeAlerts() in utils/weatherAlerts.ts applied in
    route-alerts.tsx, weather-alerts.tsx, route.tsx so the list and counts agree.
    Not changed: risk scoring still dedupes by id only (separate from the display bug).
63. [CRITICAL] Bridge/Weather fix inconsistent severity colors - FIXED+TESTED (Android).
    Cause: route-alerts.tsx checked the NWS `severity` field before the product type, so a
    Flood WATCH with severity Severe rendered red like a Warning while the same Watch with
    severity Moderate rendered orange. Android now colors by product type in the event name
    (Warning/Emergency red, Watch orange, Advisory/Alert amber, Statement blue); severity is
    only a fallback. iOS keeps the original logic verbatim (getLegacyAlertLevelStyle, pinned
    by a test) per the Android-only rule.
64. [CRITICAL] Bridge/Weather header overlaps status bar - FIXED (padding math unit-tested;
    NEEDS MANUAL PHONE CHECK). app.json enables edge-to-edge, so Android draws behind the
    status bar; route-alerts.tsx gave only iOS a top inset and weather-alerts.tsx used a
    fixed 16. New getAndroidHeaderTopPadding(insets.top) (inset + 8, same gap as iOS) in
    utils/layoutInsets.ts; reusable for items 17 and 40. iOS expressions untouched.
65. [CRITICAL] Bridge/Weather test Gregson St 12'4" bridge Durham NC - TESTED (commit
    9fb58eca). Live Nominatim confirms OSM "11-foot-8 Bridge" @ 35.9990755,-78.9101316;
    regression test uses its real documented 12'4" clearance vs 13.5ft vehicle. Live
    Overpass verification BLOCKED from sandbox (IP ban) — honestly disclosed, mocked
    with real-world values.
66. [CRITICAL] Bridge/Weather short routes showing zero miles - FIXED+TESTED.
    The backend measures distance correctly; precision was lost after that: the response
    rounded to 1 decimal (a route under 0.05 mi became 0.0, which the UI treats as missing
    and shows '--') and route.tsx used Math.round (anything under 0.5 mi read '0 mi').
    BACKEND (shared): round_route_miles() keeps 2 decimals under 1 mile, never below 0.01.
    FRONTEND (Android-gated): formatDistanceMiles() shows feet under 0.1 mi, one decimal
    under 10 mi, whole miles beyond; used for the summary stat, spoken summary, share text
    and turn-by-turn step distances. iOS expressions unchanged.
67. [CRITICAL] Bridge/Weather verify intersection geocoding - PARTIAL: encoding bug FIXED+TESTED
    (BACKEND); intersection RESOLUTION accuracy PENDING VERIFICATION (cannot test here).
    Fixed: the user's text was put into the Mapbox URL path unencoded in three places
    (route geocode, autocomplete, POI search), so an intersection typed with '/', '#' or '?'
    (e.g. 'Gregson St / W Main St') corrupted the request and looked up a different place or
    none. Now URL-encoded; 6 tests pin the exact request URL.
    NOT verified: whether Mapbox v5 mapbox.places resolves an intersection ('A & B') to the
    crossing rather than a point on one street or a city centre. This environment has no
    MAPBOX_ACCESS_TOKEN, so no live call was possible and nothing was assumed. Also note
    limit=1 with no check of place_type/relevance, so an unresolved intersection can
    silently become a nearby or city-level point. Manual phone test: enter the Gregson St /
    Durham intersection as origin and confirm the pin and the route start.
68. [CRITICAL] Bridge/Weather verify detection uses real geometry+height, never
    false-safe - FIXED+TESTED (commit 9fb58eca, see item 61).
69. Home: recent routes don't repopulate origin/destination - FIXED+TESTED
70. Home: restore Favorites save - FIXED+TESTED
71. Home: truncated Boondockers/Tractor Trailer/How To Use buttons - FIXED (phone check pending)
72. Home: split vehicle height feet/inches - FIXED+TESTED
73. Push notifications disappear instead of opening alert (fg/bg/terminated) - FIXED+TESTED (Android device checks pending)

## Notes / findings log
(append here as work progresses)

- Commit policy: backend changes go in their own `[BACKEND]` commits (shared backend, not
  deployed without approval); frontend changes in separate commits. Earlier commits
  (90ce3401, 31b2b667, 9fb58eca, a547edcf) mixed both and predate this policy.
- Backend fixes reach iOS clients too once the shared backend is deployed (they are bug
  fixes; no iOS file, branch, RevenueCat, billing or dashboard code is touched).
- Pre-existing, outside the 73 items: route.tsx uses Ionicons name="truck" (not a valid
  Ionicons name; tsc error TS2322, icon likely renders as a '?' glyph). Not fixed.
- Pytest disables the in-memory caches (PYTEST_CURRENT_TEST), so
  test_route_alerts_endpoint.py's shape test passes without ever loading route context;
  new endpoint tests patch get_route_context_async directly.

- IMPORTANT ENVIRONMENTAL FINDING (2026-12-13): this sandbox/Codespace's outbound IP is
  PERMANENTLY BANNED from overpass-api.de (confirmed via live curl: returns HTTP 200 with
  body {"error": "Your queries are permanently banned from overpass-api.de..."}).
  lz4.overpass-api.de (same provider/subdomain) returns the same ban. overpass.kumi.systems
  independently fails with its own unrelated server error ("osm3s_osm_base" missing file).
  z.overpass-api.de not yet tested. This is a SANDBOX-SPECIFIC network reputation issue, NOT
  necessarily affecting the production Render server (different egress IP) -- but IS a strong,
  plausible explanation for why MULTIPLE real-world Overpass-dependent features (Dump Station
  Finder item 11, Truck Restrictions item 57) have been failing "at every radius" in the field:
  if production's IP is similarly banned/rate-limited by the single hardcoded overpass-api.de
  endpoint with no fallback, every request fails identically regardless of input. This is
  exactly why the multi-mirror fallback fix (item 58) matters, and should be applied
  everywhere a single Overpass URL is hardcoded without fallback (grep for literal
  "https://overpass-api.de/api/interpreter" across server.py -- several call sites still only
  use ONE hardcoded URL, e.g. Campsite Index shade/access scoring -- these are candidates for
  the same fix). Given this ban, LIVE verification of real Overpass data (e.g. item 65's
  Gregson St bridge, item 59's h/w/w/hazmat accuracy) is NOT currently possible from this
  sandbox -- tests for these items use realistic mocked Overpass responses (matching real,
  independently-confirmed data where available) rather than fabricated/guessed values, and
  this limitation is disclosed per-item rather than claimed as "verified".
- SESSION RECOVERY (2026-12-13, Claude Code): previous Copilot session interrupted ~19:50
  UTC while investigating items 62/63/64 (no edits made — working tree was clean).
  Register brought into the repo; resuming with items 62/63/64.

## Release preflight checkpoint — 2026-12-14 (continuation)

- 73a20671: app.json Firebase path now points to tracked native Android config; package com.routecast.app matches. Native and Expo version code 251; unused Play code not verified. Native Gradle release currently references debug signing; EAS managed release credentials must be verified before build.
- 5cc385b3: account render guard and nullable/invalid date formatting; no entitlement decisions changed.
- 92fe2f6a: infer concrete typed array backing for browser push key; 3fa8e83e: replace unsupported truck glyph with bus-outline. Shared UI icon substitution affects both platforms; no native iOS changes.
- Isolated exact push decoder compiled with local TypeScript 5.8.3 (strict, ES2022+DOM) and passed Node 22.16.0 byte regression for AQID-_8 -> 1,2,3,251,255. This is not the project's TypeScript 5.9.2 or complete suite.
- Full execution blocker: local container git ls-remote fails DNS resolution of github.com; no repository checkout or project dependencies mounted. GitHub connector remains available for source edits. Need existing authorized checkout with frozen dependencies and Node 20.19.x; rerun full tsc/Jest and backend tests. Do not invoke paid CI or EAS. API prefix/QA host and release signing remain unverified. No build or deployment.

- c312d8e5 / 9a435999: both SmartDelay handler copies now include Expo foreground banner/list flags alongside existing alert/sound/badge flags. Existing listener removal retained. Shared JS flags preserve intended foreground display; physical iOS/Android behavior not verified. Claim-log legacy FileSystem import, cache guard and Base64 export confirmed by source inspection. Full compilation and runtime regression not run (checkout/dependencies unavailable). EAS development URL includes /api while route.tsx appends /api; normalize Android route call sites next and verify QA host before build. No deployment or build.

### Nationwide weigh station follow-up — user priority, 2026-12-14
- Keep original items 47–49 OPEN/PARTIAL. California's 53-record snapshot is California-only, not nationwide coverage.
- Investigate federal/national public datasets first, then inventory official sources for all 50 states (coverage, license, date, coordinates, route, direction, hours and live status availability). Prefer free authoritative sources; document unavailable states rather than fabricate coverage.
- Implement Android-only source integration with provenance, deterministic dedupe that preserves opposite-direction facilities, existing mapping fallback, explicit coverage limitations and unknown live status unless independently verified. Add offline fixtures and multi-state/border/radius regressions; distinguish published hours from actual live status. Document refresh process and completeness evidence. No paid calls, deployment or iOS/billing changes. Keep release gate and physical checklist aligned. This is a new outstanding implementation task, not a completed fix.

- f57b51c8: Android normal weigh search includes local Caltrans results and falls back to them on online failure; exact name/coordinates/direction dedupe only (near matches still need review). Three isolated Node merge assertions passed (duplicate, opposite direction, radius/empty provider); not a project test. No added API requests. Federal NTAD WIM layer https://catalog.data.gov/dataset/weigh-in-motion-wim-stations is traffic sensor data, not verified pull-in enforcement facilities; FHWA enforcement dataset https://data.transportation.gov/Roadways-and-Bridges/Truck-Size-and-Weight-Enforcement-Data/mt5m-skz3 contains state totals, not locations. Do not import either as stop locations. Next: validate official state sources, improve dedupe and Google radius/query strategy with cost review; deployed backend revision still unknown. Items 47–49 remain partial.

- 216abb40: Android route heartbeat and follow-up alerts now use shared buildUrl, preventing duplicate /api on development host. Legacy non-Android URL expression preserved. Three source assertions passed; no runtime or project suite claim. Fresh git ls-remote again failed DNS github.com; Node 22.16.0 only confirmed locally, no checkout/deps. Backend separate commit 134bdcc9 validates radius, retains up to 20 Google results and broadens name filtering; actual query and 50 km bias unchanged, not deployed or runtime tested. Android copy still describes currently deployed 10-result behavior pending backend revision verification. Next: stale follow-up alert response guard, version/signing verification, full suite and QA host. No paid calls.

- 1c6e8c69: Android follow-up hazard response now checks effect lifetime and current route ID inside state updater; legacy non-Android behavior preserved. Four isolated predicate cases passed (different route, cleanup, same route, legacy); not a React integration test. Existing empty-response policy unchanged to avoid discarding warnings without verified completeness. Next verify same-ID replacement behavior, full suite, signing/version and QA host. Nationwide items remain open. No build/deploy.

- 9d4f4d6a: Android weigh station results retain Caltrans provenance in combined searches, avoid unnecessary facility lookup for official rows, reject missing/non-array station payloads and compare duplicates only against in-radius provider rows. Four post-commit source assertions passed; no runtime test. Backend alert dedupe review confirms sparse identity guard and content-sensitive keys already present on isolated branch; no redundant edits. Nationwide coverage, near-match dedupe, live status, full suites and signing remain open. No deployment or paid requests.

- 70657213: Android weigh search rejects malformed individual rows (name, coordinates, distance and optional text) before rendering, using existing offline fallback/error path. Six equivalent isolated JS predicate cases passed; no project compile or device test. iOS guard unchanged. Fresh git ls-remote still fails DNS github.com; /mnt/data empty, Node 22.16.0, EAS CLI absent. Next: actual checkout/dependencies, full suite, QA host, signing and unused Play code; nationwide coverage remains open. No backend edits or deployment this run.

- cc1f7f49: exact provider/Caltrans duplicates now retain the official row rather than discarding its provenance. Three equivalent isolated JS assertions passed (official precedence, opposite direction, radius exclusion); not a project suite. Near matches and nationwide coverage remain open. Both branch heads and all three audit/checklist/plan documents reviewed. Fresh git ls-remote fails DNS github.com; no mounted checkout or EAS CLI, Node 22.16.0. No backend change. Next: reconcile audit/checklist with current branch and obtain authorized checkout, full tests, QA host, signing and unused Play code. No deployment/build.

- 74d2da34 (Dec 15): Android online weigh search rejects empty, malformed and out-of-range coordinates before API call; offline fallback no longer switches refresh/error retry to California-only mode. Seven isolated Node coordinate assertions passed; retry behavior source-reviewed only. iOS parsing preserved. Both heads and audit/checklist/backend plan reviewed. Fresh git ls-remote failed DNS github.com; no checkout in /mnt/data, Node 22.16.0, no EAS CLI. Full suites, signing, unused code, QA host and nationwide coverage remain open. No build/deploy or backend edits.

- 9ed3ba17 (Dec 15): Android weigh station search now guards success/error against changed coordinates/radius and overlapping requests, hides results for mismatched input, and prevents an old request from clearing a newer loading state. Four checks executed against the extracted actual JS predicate passed (current, superseded, changed input, legacy). Not a React/device test; input changed away and back before completion can still match the original query, which is acceptable for identical coordinates/radius but needs lifecycle review. Both heads and three audit documents reviewed. Audit TypeScript/Firebase descriptions are historical, not current test evidence; full suites, signing, QA host, unused code, authoritative nationwide coverage and deployed backend revision still open. No backend edits/build/deploy.

- 0f2cbec5 (Dec 15): Android weigh station list keys now distinguish direction and repeated records; structured API error details fall back to a string instead of crashing React Text. Six assertions against extracted committed expressions passed, including legacy branches; not a full application test. Both branch heads and audit/checklist/plan reviewed. Fresh git ls-remote fails DNS github.com; Node 22.16.0, no EAS CLI or checkout. Full suites, signing, unused code, QA host, nationwide coverage and deployed revision remain blocked/unverified. No backend change, build or deployment.

- 779bf242 (Dec 15): Android strips provider-supplied officialSource before merging verified local Caltrans inventory, preventing an online row from being mislabeled as official or skipping facility lookup. Five isolated JS checks against the replacement expression passed (strip, preserve name, no mutation, legacy identity, legacy empty); committed source verified. Full app tests not run. Both branch heads and audit/checklist/plan reviewed; fresh checkout fails DNS github.com, Node 22.16.0, EAS absent, /mnt/data empty. Need authorized checkout with dependencies, QA host and deployed revision, unused Play code and existing signing verification; nationwide authoritative coverage still partial. No backend edit, build or deploy.


## Release hold handoff — 2026-12-15

- Verified Android head 4b354daf and isolated backend head 134bdcc9 unchanged before this handoff. Fresh git ls-remote failed `Could not resolve host: github.com`; no mounted checkout, EAS CLI or adb; Node v22.16.0. No new application tests or source fixes this run.
- Re-read package scripts: `npm run typecheck` and `npm test -- --runInBand` from frontend. EAS production Android pins Node 20.19.4, local version source, autoIncrement false. Expo/native agree on com.routecast.app, 1.0.179, code 251; Firebase path points to native file. Native release references debug signing; existing managed release key and unused Play code require owner verification, not key generation.
- Resume with an authorized checkout of this repair branch and frozen frontend dependencies (Yarn classic lockfile, Node 20.19.4). Run typecheck and full Jest, capture actual output; run backend suites only on isolated candidate against verified deployed revision with recorded fixtures. Confirm QA host, Play code availability and existing EAS signing without exposing secrets or starting a build. Physical checklist remains unrun; authoritative nationwide inventory remains partial. No deployment or build authorized. Pause recurring repairs pending checkout/test access rather than repeat source-only edits or claim readiness.
