import { Platform } from 'react-native';

/**
 * Platform-aware safe-area spacing. The system insets (status bar / Dynamic Island
 * on top, home indicator / Android navigation bar on the bottom) are always added;
 * only the small visual gap beyond them differs.
 *
 * Android runs edge-to-edge (app.json `edgeToEdgeEnabled`), so content is drawn
 * under the status and navigation bars and every header/footer must add the insets.
 * iOS gaps are the values already tested on device; do not change them casually.
 */

/** Minimum comfortable touch target (iOS HIG 44pt, Material 48dp). */
export const MIN_TOUCH_TARGET = 44;

/** Extends a small control's tappable area without changing its layout. */
export const TOUCH_SLOP = { top: 12, bottom: 12, left: 12, right: 12 } as const;

/** Top padding that keeps a header fully below the status bar / Dynamic Island. */
export function headerTopPadding(
  insetTop: number,
  iosGap = 8,
  androidGap = 16,
  os: string = Platform.OS,
): number {
  const top = Number.isFinite(insetTop) && insetTop > 0 ? insetTop : 0;
  return top + (os === 'ios' ? iosGap : androidGap);
}

/**
 * Bottom padding that keeps a footer action bar above the home indicator /
 * Android navigation bar (3-button navigation included). The Android floor is the
 * value tested on device for the route footer; some edge-to-edge devices report a
 * smaller bottom inset than the bar they draw.
 */
export function footerBottomPadding(insetBottom: number, os: string = Platform.OS): number {
  const bottom = Number.isFinite(insetBottom) && insetBottom > 0 ? insetBottom : 0;
  return os === 'ios' ? Math.max(bottom, 12) + 4 : Math.max(bottom, 32) + 8;
}
