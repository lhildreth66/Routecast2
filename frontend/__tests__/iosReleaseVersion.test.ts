const fs = require('fs');
const os = require('os');
const path = require('path');
const { validate, compare } = require('../scripts/validate-ios-release');

const FRONTEND = path.resolve(__dirname, '..');

function fixture(overrides: { version?: string; buildNumber?: string; plistVersion?: string; plistBuild?: string; marketing?: string[]; approved?: string } = {}) {
  const v = overrides.version ?? '1.0.167';
  const b = overrides.buildNumber ?? '21';
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ios-release-'));
  fs.mkdirSync(path.join(dir, 'ios/Routecast'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'ios/Routecast.xcodeproj'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'app.json'), JSON.stringify({ expo: { version: v, ios: { buildNumber: b } } }));
  fs.writeFileSync(path.join(dir, 'ios-release-state.json'), JSON.stringify({ lastApprovedVersion: overrides.approved ?? '1.0.166' }));
  fs.writeFileSync(
    path.join(dir, 'ios/Routecast/Info.plist'),
    `<dict><key>CFBundleShortVersionString</key>\n<string>${overrides.plistVersion ?? v}</string><key>CFBundleVersion</key><string>${overrides.plistBuild ?? b}</string></dict>`,
  );
  fs.writeFileSync(
    path.join(dir, 'ios/Routecast.xcodeproj/project.pbxproj'),
    (overrides.marketing ?? [v, v]).map((m) => `MARKETING_VERSION = ${m};`).join('\n'),
  );
  return dir;
}

describe('iOS release version validation', () => {
  it('accepts the repository as committed', () => {
    expect(validate(FRONTEND).errors).toEqual([]);
  });

  it('orders versions numerically, not lexically', () => {
    expect(compare('1.0.167', '1.0.166')).toBeGreaterThan(0);
    expect(compare('1.0.10', '1.0.9')).toBeGreaterThan(0);
    expect(compare('1.0.166', '1.0.166')).toBe(0);
  });

  it('rejects a version that is not higher than the last approved version', () => {
    expect(validate(fixture({ version: '1.0.166' })).errors.join('\n')).toMatch(/not higher than the last approved/);
    expect(validate(fixture({ version: '1.0.165' })).errors.join('\n')).toMatch(/not higher than the last approved/);
  });

  it('rejects disagreement between app.json, Info.plist and every MARKETING_VERSION', () => {
    expect(validate(fixture({ plistVersion: '1.0.166' })).errors.join('\n')).toMatch(/CFBundleShortVersionString/);
    expect(validate(fixture({ marketing: ['1.0.167', '1.0'] })).errors.join('\n')).toMatch(/MARKETING_VERSION "1.0"/);
    expect(validate(fixture({ plistBuild: '20' })).errors.join('\n')).toMatch(/CFBundleVersion/);
  });
});
