import { ACTION_BAR_BASE_PADDING, getActionBarBottomPadding } from '../app/utils/layoutInsets';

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
