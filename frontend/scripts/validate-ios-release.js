#!/usr/bin/env node
/**
 * Pre-release check for iOS builds. Fails when the marketing version is not
 * strictly higher than the last Apple-approved version (ITMS-90186/ITMS-90062)
 * or when the version/build number differ between app.json, Info.plist and the
 * Xcode project. Android fields are never read for validation.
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

function plistString(xml, key) {
  const match = xml.match(new RegExp(`<key>${key}</key>\\s*<string>([^<]*)</string>`));
  return match ? match[1].trim() : null;
}

function validate(root) {
  const errors = [];
  const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

  const expo = JSON.parse(read('app.json')).expo;
  const state = JSON.parse(read('ios-release-state.json'));
  const plist = read('ios/Routecast/Info.plist');
  const pbxproj = read('ios/Routecast.xcodeproj/project.pbxproj');

  const version = expo.version;
  const buildNumber = expo.ios && expo.ios.buildNumber;
  const plistVersion = plistString(plist, 'CFBundleShortVersionString');
  const plistBuild = plistString(plist, 'CFBundleVersion');
  const marketing = [...pbxproj.matchAll(/MARKETING_VERSION = ([^;]+);/g)].map((m) => m[1].trim());

  if (!SEMVER.test(version || '')) errors.push(`app.json version "${version}" must be x.y.z`);
  if (!SEMVER.test(state.lastApprovedVersion || '')) errors.push('ios-release-state.json lastApprovedVersion must be x.y.z');
  if (plistVersion !== version) errors.push(`Info.plist CFBundleShortVersionString "${plistVersion}" != app.json version "${version}"`);
  if (marketing.length === 0) errors.push('No MARKETING_VERSION found in the Xcode project');
  marketing.forEach((m) => {
    if (m !== version) errors.push(`Xcode MARKETING_VERSION "${m}" != app.json version "${version}"`);
  });
  if (!/^\d+$/.test(buildNumber || '')) errors.push(`app.json ios.buildNumber "${buildNumber}" must be an integer`);
  if (plistBuild !== buildNumber) errors.push(`Info.plist CFBundleVersion "${plistBuild}" != app.json ios.buildNumber "${buildNumber}"`);
  if (SEMVER.test(version || '') && SEMVER.test(state.lastApprovedVersion || '') && compare(version, state.lastApprovedVersion) <= 0) {
    errors.push(`Version ${version} is not higher than the last approved version ${state.lastApprovedVersion}; Apple will reject the upload (ITMS-90186 / ITMS-90062). Bump the version in app.json, Info.plist and MARKETING_VERSION.`);
  }

  return { errors, version, buildNumber, lastApprovedVersion: state.lastApprovedVersion };
}

module.exports = { validate, compare };

if (require.main === module) {
  if (process.argv.includes('--only-ios-builds') && process.env.EAS_BUILD_PLATFORM !== 'ios') {
    console.log('Skipping iOS release validation (not an iOS EAS build).');
    process.exit(0);
  }
  const result = validate(path.resolve(__dirname, '..'));
  if (result.errors.length) {
    console.error('iOS release validation FAILED:');
    result.errors.forEach((e) => console.error(`  - ${e}`));
    process.exit(1);
  }
  console.log(`iOS release validation passed: version ${result.version} (build ${result.buildNumber}) > last approved ${result.lastApprovedVersion}`);
}
