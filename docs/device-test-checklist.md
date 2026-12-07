# Physical-device test checklist (iOS 1.0.167 / build 23 TestFlight, Android 1.0.179 / 251 line)

Automated tests cover the logic of everything below; **none of it has been run on a device yet.** Tick each
item on a real phone. Use a sandbox Apple ID / a Play license-tester account for purchases.

## Registration and email verification (iPhone)
- [ ] Sign up → "Check Your Email" screen with "I've Verified My Email" button.
- [ ] Open the email link on **another device** (laptop). Return to the iPhone: it moves to **Sign In** by itself
      (verified banner + email prefilled) within ~5 s, no tap needed.
- [ ] Repeat, but lock the phone / background the app for a few minutes before returning.
- [ ] Repeat, but force-quit RouteCast after signup; reopen after verifying elsewhere → lands on Sign In with the banner.
- [ ] Sign in → paywall → purchase flow starts (RevenueCat), no "billing not configured" message.

## Subscription management (iPhone, sandbox)
- [ ] Prices shown on Account come from the App Store (not hardcoded); annual "Save ~N%" is plausible.
- [ ] Manage Subscription opens Apple's sheet/page; returning refreshes status.
- [ ] Monthly → Annual switch (confirm dialog, no double charge, plan shows Annual afterwards).
- [ ] Restore Purchases on Account and on the paywall.
- [ ] Status, "Renews / Access Ends", Auto-Renew and Billed Via rows are correct for monthly, annual and a canceled sub.

## Subscription management (Android, license tester)
- [ ] Account shows **Switch to Annual** only for an *active monthly* Google subscriber (not trial/annual/canceled).
- [ ] Switch: Google Play sheet shows the amount; after confirming, Account shows the Annual plan; no second subscription
      in Play → Payments & subscriptions; cancelling the sheet changes nothing.
- [ ] Manage Subscription opens the Play subscriptions page for RouteCast. Restore Purchases works from the Subscription screen.

## Routing, radar, recommended routes, navigation (both)
- [ ] Origin and destination "Use My Current Location" (permission prompt, then "Using Current Location"); swap carries it.
- [ ] A trip with a stop and a Current Location origin keeps the stop in the maps handoff.
- [ ] Live radar (home and route screens): current frame, no "Zoom Level Not Supported" tiles when zoomed in.
- [ ] Recommended Route card, View Recommended Route Map, hazard polygons (SMART_REROUTE_ENABLED=1 on Render).
- [ ] Navigate button: Google Maps opens with the recommended route and waypoints. Android: with Google Maps disabled it still
      opens something. iPhone: with Google Maps **not installed** it opens Google Maps in Safari (note whether the app opens
      when installed — universal link behaviour is the main unverified item).

## Layout and accessibility (both)
- [ ] Headers/Back buttons clear the status bar / Dynamic Island; bottom buttons clear the home indicator / 3-button bar.
- [ ] Account screen at the **largest font size** and on the smallest phone: Features row wraps/stacks, nothing overlaps.
- [ ] Version label on Account shows the installed version and build (iOS 1.0.167 (build 23); Android 1.0.179 (build 251)).
