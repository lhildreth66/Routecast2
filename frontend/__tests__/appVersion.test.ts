const mockApplication: { nativeApplicationVersion: string | null; nativeBuildVersion: string | null } = {
  nativeApplicationVersion: '1.0.167',
  nativeBuildVersion: '23',
};
let mockExpoVersion: string | undefined = '9.9.9';
jest.mock('expo-application', () => ({
  __esModule: true,
  get nativeApplicationVersion() { return mockApplication.nativeApplicationVersion; },
  get nativeBuildVersion() { return mockApplication.nativeBuildVersion; },
}), { virtual: true });
jest.mock('expo-constants', () => ({ __esModule: true, default: { get expoConfig() { return { version: mockExpoVersion }; } } }), { virtual: true });

import { getInstalledVersion, getVersionLabel } from '../app/utils/appVersion';

describe('installed version label', () => {
  beforeEach(() => {
    mockApplication.nativeApplicationVersion = '1.0.167';
    mockApplication.nativeBuildVersion = '23';
    mockExpoVersion = '9.9.9';
  });

  it('reads the native bundle version and build, not a hardcoded string', () => {
    expect(getVersionLabel()).toBe('v1.0.167 (build 23)');
    mockApplication.nativeApplicationVersion = '2.4.1';
    mockApplication.nativeBuildVersion = '104';
    expect(getVersionLabel()).toBe('v2.4.1 (build 104)');
  });

  it('never shows the stale v1.0.166 (build 9) label', () => {
    expect(getVersionLabel()).not.toMatch(/1\.0\.166|build 9\)/);
  });

  it('omits the build when unavailable and falls back to the app config version on web', () => {
    mockApplication.nativeBuildVersion = null;
    expect(getVersionLabel()).toBe('v1.0.167');
    mockApplication.nativeApplicationVersion = null;
    expect(getInstalledVersion()).toEqual({ version: '9.9.9', build: null });
    expect(getVersionLabel()).toBe('v9.9.9');
  });

  it('returns an empty label when no version is known at all', () => {
    mockApplication.nativeApplicationVersion = null;
    mockApplication.nativeBuildVersion = null;
    mockExpoVersion = undefined;
    expect(getVersionLabel()).toBe('');
  });
});
