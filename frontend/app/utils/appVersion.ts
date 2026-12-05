import * as Application from 'expo-application';
import Constants from 'expo-constants';

/**
 * The installed app's version and build, read from the native bundle
 * (CFBundleShortVersionString / CFBundleVersion on iOS, versionName / versionCode
 * on Android) so it can never go stale like a hardcoded label.
 */
export function getInstalledVersion(): { version: string | null; build: string | null } {
  const version = Application.nativeApplicationVersion || Constants.expoConfig?.version || null;
  const build = Application.nativeBuildVersion || null;
  return { version, build };
}

export function getVersionLabel(): string {
  const { version, build } = getInstalledVersion();
  if (!version) return '';
  return build ? `v${version} (build ${build})` : `v${version}`;
}
