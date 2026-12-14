# RouteCast Android release audit | 14 December 2026

**Hold release.** The branch is ready for review. An approved physical QA build is still needed. No build, deployment, paid provider request, merge or device sign-off was performed. See the [single-build checklist](ANDROID_PHYSICAL_CHECKLIST_20261214.md) and [separate server plan](BACKEND_DEPLOYMENT_PLAN_20261214.md).

Reviewed android-v1.0.179 (59f862e) through c3fe22f and the changes accompanying this report. The [register](../ANDROID_REPAIR_REGISTER_20261213.md) retains all 73 entries. Nine remain partial. Passing tests do not establish field coverage.

## Source decisions

| Item | Evidence and Android behavior | What would close the gap |
|---|---|---|
|36|The [FCC map](https://help.bdc.fcc.gov/hc/en-us/articles/13532984820379-What-s-on-the-National-Broadband-Map) models outdoor and in-vehicle coverage. [Carrier GIS downloads](https://help.bdc.fcc.gov/hc/en-us/articles/43909220634651-How-to-Download-Mobile-Broadband-Coverage-Data-from-the-FCC-s-National-Broadband-Map-Step-by-Step-Instructions) require matching geography, provider, technology and vintage. Android can show explicit mapped operator matches within 10 km and map links.|Validate a licensed, dated spatial extract against samples and field measurements before predicting reception. Proximity alone cannot establish bars.|
|44|A [Durham NWS grid](https://api.weather.gov/points/35.9991,-78.9101) and direct OpenStreetMap extract produced 24.2 mph from 190°, shade proxy 60 and access proxy 85. The Android model returned 32–82. Wind contributes 20%, shade and access 15% each. Slope, signal and passability account for the remaining 50%. A single [USGS elevation](https://www.usgs.gov/faqs/how-accurate-are-elevations-generated-elevation-point-query-service-national-map) cannot establish campsite grade.|Recheck the actual device Overpass path. Mirrors timed out or returned error XML. Compare estimates to field observations. Require all six factors for one score.|
|47–49|Added an offline California option from [Caltrans, Commercial Vehicle Enforcement Facilities](https://publish.data.ca.gov/dataset/commercial-vehicle-enforcement-facilities), CC Attribution. The [state layer](https://caltrans-gis.dot.ca.gov/arcgis/rest/services/CHhighway/Vehicle_Enforcement_Facilities/FeatureServer/0) yielded 53 distinct points with direction, 52 with a route. Status and bypass remain unknown. Added [Oregon’s directory](https://www.oregon.gov/odot/mct/pages/oregon-weigh-stations.aspx). The general provider caps at 10 and prioritizes 31 miles.|Compare dated state lists for completeness. Require an authoritative time-stamped operating feed for live status. [Weigh-in-motion sensors](https://catalog.data.gov/dataset/weigh-in-motion-wim-stations) do not establish staffed station activity.|
|52–53|Android links directly to [Pilot Prime Parking](https://pilotcompany.com/park), [TA/Petro](https://www.ta-petro.com/location/) and [Love’s](https://www.loves.com/locations). A reserved space does not determine terms for every space.|Confirm the exact facility, date and space before assigning a price or reservation requirement.|
|55|Added [CAT Scale](https://catscale.com/cat-scale-locator/) and [Blue Beacon](https://bluebeacon.com/locations/) directories alongside operator links. A category alone cannot establish commercial capability.|Verify each location and service with its operator. No booking, calls or payments were made.|
|67|OSM shows a [shared Gregson and W Main node](https://www.openstreetmap.org/node/170521526) near 36.0000264, −78.9092505, distinct from the [bridge](https://www.openstreetmap.org/way/165260269) near 35.9990755, −78.9101316. Encoding has a regression test. [v6 intersection documentation](https://docs.mapbox.com/api/search/geocoding/#intersection-search-support) does not verify the configured [v5 response](https://docs.mapbox.com/api/search/geocoding-v5/).|Compare a permitted recorded response against the shared node and inspect the resulting route geometry. No paid geocode was run.|

The Caltrans snapshot was retrieved December 14, 2026. For refresh, query the complete layer in WGS84, verify the record count against the layer, check pagination and unique valid coordinates, retain FACILITY_NAME, ROUTE, DIRECTION, Latitude and Longitude, and preserve missing routes. Update the date, attribution, count and tests together. Distances are straight-line estimates. Directory links contain no driver coordinates. The separate voluntary OSM lookup sends facility coordinates and requires an unambiguous name match within 100 m.

## Platform review

- Reviewed the branch diff for native iOS, dashboard, billing and entitlement changes. No such files were edited. Shared TypeScript still ships to both mobile clients. Platform tests cover selected branches, with no physical iPhone verification.
- Checked Expo location delegation on non-Android, Android cache and timeout logic, manual location search, city labels, home history, favorites and vehicle fields. Checked Android planner controls, checklist persistence, solar, wind, water, connectivity, campsite screens and truck directory rendering. The California JSON uses Android module resolution with an empty default implementation.
- Corrected shared route bridge and truck empty-state paths that had changed legacy behavior. Restored legacy non-Android messages. Android distinguishes skipped, unavailable and checked results, handles structured bridge warnings, and suppresses reassuring weather copy on missing or failed checks. Android notification handling waits for session readiness. Reviewed inset and route navigation branches.
- Tests include platformAlerts, releaseGates, caltrans and device location cases. The six earlier server commits affect every client if deployed. Client gates cannot isolate those responses. Require separate compatibility review before any server rollout.

## Reproducible test results

| Check | Result |
|---|---|
|Frontend, Node 20.11.1, Yarn 1.22.22 frozen lockfile with install scripts and engine checks disabled, then `npm test -- --runInBand --silent` in frontend|668 passed, 1 failed out of 669. 36 of 37 suites passed. Only the existing billingGuards.test.ts verifySuccessRoute failure remains. Billing was left alone.|
|Frontend `node node_modules/typescript/bin/tsc --noEmit`|21 errors. Same file and diagnostic-code set when replaying the 59f862e source tree with the same dependencies. Earlier 17-error run used different dependencies.|
|Complete backend collection, Python 3.11.18 and 3.12.16|Each run passed 772 of 784, with 12 failures. All 64 targeted tests passed. See the server plan for setup, investigation and release criteria.|

TypeScript groups comprise account nullability/timestamps (11), claim-log file exports (2), truck icon (1), notification refs (2), SmartDelay handlers (2), notification handler/subscription API (2) and web push buffer types (1). These existing errors remain unresolved. Validate the notification lifecycle on device. Dependency engine and peer warnings mean local tests cannot certify a release toolchain.

## Before authorizing a build

1. Confirm package com.routecast.app, version 1.0.179 and code 251 in app.json and native Gradle. Version source is local and Android production auto-increment is off. Verify an unused release code before distribution.
2. Resolve the app.json googleServicesFile reference to ./google-services.json, absent at frontend root. The tracked native Android file matches the package. Confirm which config the intended build consumes without logging secrets. Check coarse/fine location, Internet and notification permissions in the final manifest.
3. Verify QA host and API prefix on cold launch and after push. Production config uses a bare host while development can include /api. Check older call sites for doubled /api. Avoid production traffic during QA.
4. Resolve or obtain explicit disposition of suite and type failures. Validate the checklist on the approved artifact and record any blocked cases. Require separate authorization for backend changes, deployment, merge and distribution.
