# Android backlog: Google Play Console warnings (recorded 2026-12-17)

Source: Play Console warnings on production release 251 (1.0.179), reported by owner.
Scope: Android only. NOT part of build 252 (1.0.180). No code, Gradle or EAS change has
been made for either item. Billing (expo-iap 3.3.1 -> openiap-google -> Play Billing) must
be preserved.

## B1. DEX code optimization below threshold (deadline February 2027)

| Field | Value (build 251) |
|---|---|
| Warning | "DEX code optimization is below our threshold" |
| Obfuscation | 1% (threshold 25%) |
| Uncompressed DEX | 46.4 MB |
| Consequence stated by Google | May affect visibility and publishing capabilities |

Google's requirement (Play Console technical quality requirements, Help answer 17492799): from
February 2027, uploads with non-negligible DEX must reach at least 25% optimization,
obfuscation and shrinking. Percentages per bundle are shown in App bundle explorer.

### Root cause (verified in source)
- `android/app/build.gradle`: `minifyEnabled enableProguardInReleaseBuilds`, and
  `android.enableProguardInReleaseBuilds` is not set anywhere, so R8 never runs on release.
- Release uses `getDefaultProguardFile("proguard-android.txt")`, which disables R8
  optimization (`-dontoptimize`). Enabling minify with this file alone would likely leave the
  optimization category under 25% once Play starts measuring it. Confirm with
  `-printconfiguration` on the first R8 build.
- Only obfuscation is reported today because without R8 Play can only estimate obfuscation;
  optimization and shrinking will appear once R8 metadata is present.

### AGP upgrade: NOT required
AGP comes from React Native 0.81's Gradle plugin (unpinned classpath), Gradle 8.14.3,
Kotlin 2.1.20. R8 full mode is already the default. Do not upgrade AGP for this item.

### Smallest safe change (proposed, not applied) — target build 253
1. `android/gradle.properties`: `android.enableProguardInReleaseBuilds=true`
2. `android/app/build.gradle` release block: `proguard-android.txt` -> `proguard-android-optimize.txt`.
3. Keep `shrinkResources` OFF. Play measures DEX only; resource shrinking can strip
   notification icons and images resolved by name at runtime.
4. Append keep rules (below) to `android/app/proguard-rules.pro`.
5. `eas.json` production profile: add
   `"buildArtifactPaths": ["android/app/build/outputs/mapping/release/mapping.txt"]`
   and upload mapping.txt with the AAB in Play Console (readable crash stacks).
6. Fix any build-time "Missing class" errors with targeted `-dontwarn` lines copied from
   `android/app/build/outputs/mapping/release/missing_rules.txt`, never a blanket `-dontwarn **`.

### Native dependency rule coverage (checked in node_modules)
- Ships consumer rules: expo-modules-core (covers Expo module records, SharedObject,
  enums), expo-location, react-native-reanimated, React Native core (react-android AAR).
- No consumer rules found in the package's Gradle file: expo-iap, expo-notifications, expo-av,
  expo-speech, expo-sharing, react-native-maps, react-native-screens,
  react-native-gesture-handler, react-native-webview, react-native-safe-area-context,
  async-storage, datetimepicker, expo-dev-client. Most rely on React Native / Expo annotations
  that core rules keep, but billing, notifications, maps and WebView get explicit rules.

### Proposed keep rules (conservative first pass; loosen only after device evidence)
```
# --- Billing: expo-iap -> openiap-google -> Google Play Billing ---
-keep class expo.modules.iap.** { *; }
-keep class dev.hyo.openiap.** { *; }
-keep class com.android.billingclient.** { *; }

# --- Notifications / FCM ---
-keep class expo.modules.notifications.** { *; }
-keep class * extends com.google.firebase.messaging.FirebaseMessagingService { *; }

# --- WebView JS bridge (radar / route maps use postMessage) ---
-keepclassmembers class * { @android.webkit.JavascriptInterface <methods>; }
-keep class com.reactnativecommunity.webview.** { *; }

# --- Maps ---
-keep class com.rnmaps.maps.** { *; }

# --- App entry points ---
-keep class com.routecast.app.MainActivity { *; }
-keep class com.routecast.app.MainApplication { *; }

# --- Readable crash reports (with uploaded mapping.txt) ---
-keepattributes SourceFile,LineNumberTable,*Annotation*,Signature,InnerClasses,EnclosingMethod
-renamesourcefileattribute SourceFile
```
Existing rules (reanimated, turbomodule) stay. The broad keeps cost a little obfuscation;
with 46.4 MB DEX the remaining code is expected to clear 25%, to be confirmed in App
bundle explorer before production.

### Regression tests required before promoting an R8 build
R8 failures are runtime-only (ClassNotFound / NoSuchMethod / silent JSON field loss).
Jest and tsc cannot catch them. Automated (pre-build, where an Android SDK is available):
- `./gradlew :app:bundleRelease` succeeds with no new missing-class errors.
- Script check of `mapping.txt` / `usage.txt` that these are retained, not removed:
  `com.android.billingclient.api.BillingClient`, `dev.hyo.openiap.*`,
  `expo.modules.iap.*`, `expo.modules.notifications.*`, the FirebaseMessagingService
  subclass, `com.routecast.app.MainActivity`, `MainApplication`, `com.rnmaps.maps.*`.
- Existing suites: tsc 0 errors, Jest 670/671, backend unchanged.

Physical Samsung, Internal Testing track, license-test account only:
- **Billing:** paywall shows real prices for `routecast_vs1` monthly and annual (not `$—`);
  purchase sheet opens; test purchase completes and entitlement unlocks; restore purchases;
  cancel from Play subscriptions and relaunch; no change to existing customer entitlements.
- **Notifications:** permission prompt; FCM token registers; route alert received and tapped
  in foreground, background and after swipe-close (item 73); no duplicates; SmartDelay
  registration.
- **Navigation:** cold start, sign-in/out, every Home tile opens, Android Back from deep
  screens, notification deep link, paywall guard, account screen.
- **Native integrations:** GPS fix (expo-location), react-native-maps map and markers,
  WebView radar map and postMessage, async-storage persistence across restart, date picker,
  share sheet, speech, haptics, audio (expo-av), clipboard, external links.
- Crash-free session after 30 minutes of normal use; Play pre-launch report clean.

### Rollout
252 ships without R8. 253 = R8 change only (no feature work) on its own branch, one EAS build,
Internal Testing, full checklist above, check App bundle explorer percentages, then promote.
Target build by mid-January 2027 to leave margin before the February 2027 deadline.
Rollback: revert the single property, rebuild with the next versionCode.

## B2. Deprecated edge-to-edge APIs or parameters

- Play warning on build 251: the app uses deprecated edge-to-edge APIs or parameters
  (Android 15+ deprecates status/navigation bar color APIs; target SDK is 36).
- App-owned occurrence found: `android/app/src/main/res/values/styles.xml` line 7,
  `android:statusBarColor #0a0a0a` (ignored on Android 15+; still applied on Android 14 and lower).
- No app JS/Kotlin calls to setStatusBarColor/setNavigationBarColor found. Remaining
  occurrences are expected inside React Native / Expo / library code; Play's warning detail
  lists the exact call sites and should be copied here before work starts.
- Proposed (not applied): remove the styles.xml attribute in a later build after checking
  the status bar on an Android 14-or-lower device; library call sites wait for upstream
  updates rather than patching node_modules. Advisory warning; no deadline reported.
- Not in 252. Related phone checks for insets remain items 4, 17, 18, 40, 41, 46, 64.
