#!/usr/bin/env node
/**
 * Pre-release check for Android builds. Android's version lives in three places that must agree,
 * and a plain `expo prebuild` rewrites build.gradle from app.json — which previously would have
 * replaced versionName 1.0.179 with the iOS marketing version (app.json `version`).
 *   - app.json expo.android.version     -> build.gradle versionName   (explicit, so prebuild cannot regress it)
 *   - app.json expo.android.versionCode -> build.gradle versionCode
 * Also fails if either is lower than the last Google Play release in android-release-state.json.
 * iOS fields are never read.
 */
const fs = require('fs');
const path = require('path');

const SEMVER = /^\d+\.\d+\.\d+$/;

function compare(a, b) {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < 3; i += 1) {
    if (pa[i] !== pb[i]) return pa[i] - pb[i];
  }
  return 0;
}

function gradleValue(gradle, key) {
  const match = gradle.match(new RegExp(`^\\s*${key}\\s+["']?([^"'\\s]+)["']?\\s*$`, 'm'));
  return match ? match[1] : null;
}

function validate(root) {
  const errors = [];
  const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

  const android = (JSON.parse(read('app.json')).expo || {}).android || {};
  const state = JSON.parse(read('android-release-state.json'));
  const gradle = read('android/app/build.gradle');

  const versionName = gradleValue(gradle, 'versionName');
  const versionCode = gradleValue(gradle, 'versionCode');
  const configName = android.version;
  const configCode = android.versionCode;

  if (!SEMVER.test(configName || '')) errors.push(`app.json android.version "${configName}" must be x.y.z (an explicit value stops expo prebuild from using the iOS version)`);
  if (!Number.isInteger(configCode)) errors.push(`app.json android.versionCode "${configCode}" must be an integer`);
  if (!SEMVER.test(versionName || '')) errors.push(`build.gradle versionName "${versionName}" must be x.y.z`);
  if (!/^\d+$/.test(versionCode || '')) errors.push(`build.gradle versionCode "${versionCode}" must be an integer`);
  if (versionName !== configName) errors.push(`build.gradle versionName "${versionName}" != app.json android.version "${configName}"`);
  if (String(configCode) !== versionCode) errors.push(`build.gradle versionCode "${versionCode}" != app.json android.versionCode "${configCode}"`);

  if (!SEMVER.test(state.lastReleasedVersionName || '') || !Number.isInteger(state.lastReleasedVersionCode)) {
    errors.push('android-release-state.json needs lastReleasedVersionName (x.y.z) and lastReleasedVersionCode (integer)');
  } else {
    if (SEMVER.test(versionName || '') && compare(versionName, state.lastReleasedVersionName) < 0) {
      errors.push(`versionName ${versionName} is lower than the last Google Play release ${state.lastReleasedVersionName}`);
    }
    if (/^\d+$/.test(versionCode || '') && Number(versionCode) < state.lastReleasedVersionCode) {
      errors.push(`versionCode ${versionCode} is lower than the last Google Play release ${state.lastReleasedVersionCode}`);
    }
  }
  return { errors, versionName, versionCode };
}

module.exports = { validate, compare, gradleValue };

if (require.main === module) {
  if (process.argv.includes('--only-android-builds') && process.env.EAS_BUILD_PLATFORM !== 'android') {
    console.log('Skipping Android release validation (not an Android EAS build).');
    process.exit(0);
  }
  const result = validate(path.resolve(__dirname, '..'));
  if (result.errors.length) {
    console.error('Android release validation FAILED:');
    result.errors.forEach((e) => console.error(`  - ${e}`));
    process.exit(1);
  }
  console.log(`Android release validation passed: versionName ${result.versionName} (versionCode ${result.versionCode})`);
}
