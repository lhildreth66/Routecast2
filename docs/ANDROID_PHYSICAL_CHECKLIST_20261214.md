# One-build Android acceptance checklist | 73 repair items

**Unrun.** Use one approved QA artifact throughout. Record tester, date/time, commit, build ID, Android version, device, API revision and status for each row (pass, fail or blocked). Attach redacted screenshots and timings to failures. A blocked case stays open. Never use the results for commercial clearance decisions.

## Set up once

- [ ] Confirm the QA host, free recorded fixtures and test accounts A and B with existing access. Prepare success, empty, timeout, provider error, partial and expired route fixtures. Keep paid APIs, purchases, production traffic and real customer notifications disabled. If fixtures cannot be switched externally, mark dependent cases blocked.
- [ ] Start signed in as A. Test while stationary. Use gesture navigation and normal text first. Repeat marked layout checks with three-button navigation, dark theme, large text and a small viewport. Use Android Back and the screen Back action. Keep the installation for restart tests.
- [ ] Record initial permission state. Have a controlled QA notification source available only if already approved. Record device clock and locale. Never paste tokens, account details or personal GPS logs into reports.

## Local state and location

- [ ] **1–4** Add two Camp Prep entries, check one, delete another and leave. Return after process restart. Verify progress and deletions persist. Reset clears checks while keeping custom rows and deletions. Check heading and bottom row at both text sizes.
- [ ] **5–7, 9–10** Deny location, try approximate, disable location, then grant precise and retry. Manual entry stays usable. Time cold and warm fixes separately from permission prompts. Compare with the 9.5 s acquisition budget. Rapidly tap and switch features within 15 s. Verify reuse only for a recent fix accurate to 100 m or better. Check stale/poor fix retry, no stuck spinner, readable coordinates and correct city/state or coordinate fallback. Change location and ensure late responses cannot overwrite it.
- [ ] **69–72** Select history with stale GPS and stops present. Verify origin and destination repopulate and obsolete stops clear. Save a favorite, restart and reopen. Check account B cannot see A’s local favorites or checklist, then switch back. Read Boondockers, Tractor Trailer and How To Use labels in full. Truck height 13 ft 6 in sends 13.5 ft. Reject missing height and 12 inches.

## Planners and camping

- [ ] **8, 17–19** Check propane stepper limits, furnace off and on with identical other inputs, recalculation and accessible header/Back. Furnace off removes its consumption.
- [ ] **14–16** Check 12V Fridge label, city/state and solar estimate with matched date and latitude. Check polar night gives zero and 77% retention means 23% loss. Confirm clear-sky assumptions are visible.
- [ ] **20–24** Set fresh/gray/black capacities to 40/30/20 gal, fills 75/50/25%, two people, weekly showers 7 and 0, four minutes at 1.5 gal/min. Expect daily 16/10/2 gal, 1.875/1.5/7.5 days before rounding. Gray limits the trip to 1.5 days, leaving 6 gal fresh and 0/12 gal waste space. Try full waste, empty fresh, invalid fills and zero showers.
- [ ] **25–29** Change GPS/manual point, load local wind, compare timestamp and units. Test 270° from west, 0° north, wraparound and missing data. Compass and advice must agree. Check no invented terrain or guaranteed reduction on failure.
- [ ] **30–33** Move Starlink lookup between two points. Check 75 m obstacle context, all four sectors and overhead, canopy edits, practical advice, unmapped location and no guaranteed connectivity.
- [ ] **34–37** Switch mobile operators with matched, unrelated and absent mapped sites. Compare distances within 10 km. Verify missing data stays unknown, terrain limitations and FCC/carrier links. Never infer measured reception from these results.
- [ ] **38–44** Open Campsite Index with both navigation modes. Check header, dark theme, bottom controls and keyboard. Test NWS and map success, fail each independently, then both. Keep available observations and show a range for incomplete inputs. Manual gust 20 mph, shade 25%, slope 5, access 80, signal 60, road 75 yields **68**. Reject invalid percentages. Check changing location clears stale estimates. Record live provider coverage separately.

## Directories and route fixtures

- [ ] **11–13** Try every dump radius. Check primary, fallback, valid empty and 503 detail. Retry after recovery. A timeout must never masquerade as zero results.
- [ ] **45–46** Check repeated business names, distinct nearby locations, scroll and last Truck Stops action in both navigation modes.
- [ ] **47–50** Select Little River at 41.015355, −124.107715, then go offline and check California inventory within one mile. Expect one Southbound Route 101 result at 0.0 mi. Refresh offline. Outside California check the scope message. Reconnect, switch to general results and check radius, missing highway, directory limits, official links, unknown live status, no bypass assurance and standard-map disclaimer.
- [ ] **51–53** Check parking addresses, matching and ambiguous facility tags, missing fee/reservation fields and operator links. Unconfirmed terms stay unknown. Stop before booking.
- [ ] **54–56** Filter repair, tire, truck wash and CAT Scale. Exclude passenger-only washes. Check missing or conflicting commercial capability and official directories. No unverified service promise.
- [ ] **57–60** Search truck restrictions at 25 and 100 mi. Include height, weight, width and hazmat limits on one road. Test mirror recovery, valid empty, missing data, malformed HTTP 200, timeout and failure. Keep distinct limits. No failed lookup may claim an unrestricted route.
- [ ] **61–64** Compare route, bridge and weather screens with severe, duplicate, distinct and absent alerts. Verify severity colors, readable insets and distinct skipped, unavailable and completed states. Never show All Clear for stale, loading or failed results.
- [ ] **65–68** Use recorded Durham routes crossing and avoiding the Gregson 12 ft 4 in bridge with an overheight vehicle. Verify geometry and height, no invented warning on adjacent roads, and nonzero distance on a short positive route. Check Gregson and W Main near 36.0000264, −78.9092505 separately from the bridge. Record whether a real geocoder response was available. Never drive this test.

## Notification and closeout

- [ ] **73** Grant notifications. Tap a single warning, summary and legacy payload in foreground, background and after ordinary process termination (avoid Android Force Stop). Confirm one navigation after session readiness, original text preserved and matching warning expanded first. Repeat with expired route, signed-out session, offline fetch, unrelated message and duplicate tap. Verify no stale replay on relaunch, false clearance or broken Back path. Deny notifications and verify normal app access.
- [ ] Record pass/fail/blocked by item, distinguish fixture evidence from live observations, and link defects. Stop release for any false clearance, lost warning, cross-account data, crash, incorrect calculation or unresolved critical case. Review partial coverage and suite failures against the [audit](ANDROID_RELEASE_AUDIT_20261214.md) before sign-off.
