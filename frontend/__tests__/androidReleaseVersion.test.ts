const fs = require('fs');
const os = require('os');
const path = require('path');
const { validate, gradleValue } = require('../scripts/validate-android-release');

const FRONTEND = path.resolve(__dirname, '..');

function fixture(o: { cfgName?: string | null; cfgCode?: number | string; gradleName?: string; gradleCode?: string; lastName?: string; lastCode?: number } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'android-release-'));
  fs.mkdirSync(path.join(dir, 'android/app'), { recursive: true });
  const android: Record<string, unknown> = { versionCode: o.cfgCode ?? 251 };
  if (o.cfgName !== null) android.version = o.cfgName ?? '1.0.179';
  fs.writeFileSync(path.join(dir, 'app.json'), JSON.stringify({ expo: { version: '1.0.167', android } }));
  fs.writeFileSync(
    path.join(dir, 'android-release-state.json'),
    JSON.stringify({ lastReleasedVersionName: o.lastName ?? '1.0.179', lastReleasedVersionCode: o.lastCode ?? 251 }),
  );
  fs.writeFileSync(
    path.join(dir, 'android/app/build.gradle'),
    `android {\n  defaultConfig {\n    versionCode ${o.gradleCode ?? '251'}\n    versionName "${o.gradleName ?? '1.0.179'}"\n  }\n}\n`,
  );
  return dir;
}

describe('Android release version validation (guards against an expo prebuild regression)', () => {
  it('accepts the repository as committed: 1.0.179 / 251 even though iOS app.json version is different', () => {
    const result = validate(FRONTEND);
    expect(result.errors).toEqual([]);
    expect(result.versionName).toBe('1.0.179');
    expect(result.versionCode).toBe('251');
    const expo = JSON.parse(fs.readFileSync(path.join(FRONTEND, 'app.json'), 'utf8')).expo;
    expect(expo.version).not.toBe(expo.android.version); // the iOS version must never leak into Android
  });

  it('fails when app.json has no explicit android.version (prebuild would then write the iOS version into build.gradle)', () => {
    expect(validate(fixture({ cfgName: null })).errors.join('\n')).toMatch(/android\.version/);
  });

  it('fails when build.gradle and app.json disagree on versionName or versionCode', () => {
    expect(validate(fixture({ gradleName: '1.0.167' })).errors.join('\n')).toMatch(/versionName "1.0.167" != app.json android.version "1.0.179"/);
    expect(validate(fixture({ gradleCode: '252' })).errors.join('\n')).toMatch(/versionCode "252" != app.json android.versionCode "251"/);
  });

  it('fails when either value falls below the last Google Play release', () => {
    const low = validate(fixture({ cfgName: '1.0.166', gradleName: '1.0.166', cfgCode: 238, gradleCode: '238' }));
    expect(low.errors.join('\n')).toMatch(/lower than the last Google Play release 1\.0\.179/);
    expect(low.errors.join('\n')).toMatch(/lower than the last Google Play release 251/);
  });

  it('accepts a normal forward bump', () => {
    expect(validate(fixture({ cfgName: '1.0.180', gradleName: '1.0.180', cfgCode: 252, gradleCode: '252' })).errors).toEqual([]);
  });

  it('reads build.gradle values regardless of quote style', () => {
    expect(gradleValue('    versionName "2.0.1"\n', 'versionName')).toBe('2.0.1');
    expect(gradleValue("    versionCode 7\n", 'versionCode')).toBe('7');
  });
});
