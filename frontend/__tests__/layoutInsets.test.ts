import {
  ACTION_BAR_BASE_PADDING,
  getActionBarBottomPadding,
  getAndroidHeaderTopPadding,
  HEADER_TOP_GAP,
} from '../app/utils/layoutInsets';

describe('getActionBarBottomPadding — Bottom Action Bar clears the Android system nav area', () => {
  it('adds nothing extra on devices with no reported inset (older hardware-button devices)', () => {
    expect(getActionBarBottomPadding(0)).toBe(ACTION_BAR_BASE_PADDING);
  });

  it('clears a typical gesture-navigation inset on a smaller Android screen (~16dp)', () => {
    // Smaller/compact Android phones commonly report ~16-24dp for gesture navigation.
    expect(getActionBarBottomPadding(16)).toBe(ACTION_BAR_BASE_PADDING + 16);
    expect(getActionBarBottomPadding(24)).toBe(ACTION_BAR_BASE_PADDING + 24);
  });

  it('clears a typical 3-button-navigation inset on a Galaxy-sized screen (~48dp)', () => {
    expect(getActionBarBottomPadding(48)).toBe(ACTION_BAR_BASE_PADDING + 48);
  });

  it('never produces less padding than the original base, even for a negative/invalid inset', () => {
    expect(getActionBarBottomPadding(-10)).toBe(ACTION_BAR_BASE_PADDING);
    expect(getActionBarBottomPadding(NaN)).toBe(ACTION_BAR_BASE_PADDING);
  });

  it('scales linearly with the real reported inset rather than using a fixed guess', () => {
    const small = getActionBarBottomPadding(16);
    const large = getActionBarBottomPadding(48);
    expect(large - small).toBe(32); // exactly the difference between the two real insets, nothing hardcoded in between
  });
});

describe('getAndroidHeaderTopPadding — screen headers clear the Android status bar (items 64, 40, 17)', () => {
  // app.json sets edgeToEdgeEnabled, so on Android the app draws behind the status bar and a
  // header with a fixed top padding sits underneath the clock/battery icons.
  it('adds the real status-bar inset plus the same 8dp the iOS headers use', () => {
    expect(getAndroidHeaderTopPadding(24)).toBe(24 + HEADER_TOP_GAP);
    expect(getAndroidHeaderTopPadding(48)).toBe(48 + HEADER_TOP_GAP);
  });

  it('scales with the reported inset rather than a fixed guess', () => {
    expect(getAndroidHeaderTopPadding(40)).toBeGreaterThan(getAndroidHeaderTopPadding(24));
  });

  it('falls back to the base gap for a missing, negative or invalid inset', () => {
    expect(getAndroidHeaderTopPadding(0)).toBe(HEADER_TOP_GAP);
    expect(getAndroidHeaderTopPadding(-5)).toBe(HEADER_TOP_GAP);
    expect(getAndroidHeaderTopPadding(NaN)).toBe(HEADER_TOP_GAP);
    expect(getAndroidHeaderTopPadding(undefined as any)).toBe(HEADER_TOP_GAP);
  });
});
