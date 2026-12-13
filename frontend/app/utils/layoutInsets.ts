/**
 * Android bottom-inset helpers for the persistent Bottom Action Bar — kept as a pure,
 * dependency-free function so the actual padding math can be unit-tested directly (not just
 * read from JSX), covering both 3-button and gesture navigation, across device sizes.
 */

/** Base vertical padding the action bar already used before any inset was added. */
export const ACTION_BAR_BASE_PADDING = 12;

/**
 * Returns the bottom padding for the Android persistent Bottom Action Bar, so its content
 * (including the "Navigate Recommended Route" button) always clears the Android system
 * navigation area — whether that's the 3-button bar or the gesture-navigation strip — using
 * the real inset reported by react-native-safe-area-context's useSafeAreaInsets() rather than
 * a hardcoded offset. Never produces less than the original base padding, even if the
 * reported inset is 0 (older hardware-button devices).
 */
export function getActionBarBottomPadding(safeAreaInsetBottom: number): number {
  const inset = Number.isFinite(safeAreaInsetBottom) ? Math.max(0, safeAreaInsetBottom) : 0;
  return ACTION_BAR_BASE_PADDING + inset;
}

/** Gap between the status-bar inset and the header content; matches the 8dp the iOS headers
 * already use (insets.top + 8). */
export const HEADER_TOP_GAP = 8;

/**
 * Top padding for a screen header on Android. app.json enables edge-to-edge, so the app draws
 * behind the status bar and the header must add the real top inset itself — a fixed number
 * (the old `16`) leaves the title and Back button underneath the clock and battery icons.
 */
export function getAndroidHeaderTopPadding(safeAreaInsetTop: number): number {
  const inset = Number.isFinite(safeAreaInsetTop) ? Math.max(0, safeAreaInsetTop) : 0;
  return HEADER_TOP_GAP + inset;
}
