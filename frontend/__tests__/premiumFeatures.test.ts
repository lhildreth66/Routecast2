import { FREE_FEATURES, PREMIUM_FEATURES, featuresForUser } from '../app/utils/premiumFeatures';

describe('premium feature list', () => {
  it('lists the full premium set only while the user has access', () => {
    expect(featuresForUser({ is_premium: true })).toBe(PREMIUM_FEATURES);
    expect(featuresForUser({ is_premium: false })).toBe(FREE_FEATURES);
    expect(featuresForUser(null)).toBe(FREE_FEATURES);
    expect(featuresForUser(undefined)).toBe(FREE_FEATURES);
  });

  it('never advertises backend marketing-only entitlements that are not built', () => {
    const text = PREMIUM_FEATURES.join(' ').toLowerCase();
    for (const unbuilt of ['export routes', 'priority support', 'unlimited alerts', 'advanced weather', 'truck features']) {
      expect(text).not.toContain(unbuilt);
    }
  });

  it('has no duplicate entries', () => {
    expect(new Set(PREMIUM_FEATURES).size).toBe(PREMIUM_FEATURES.length);
  });
});
