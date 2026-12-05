const mockOpenURL = jest.fn();
jest.mock('react-native', () => ({ Linking: { openURL: (...a: unknown[]) => mockOpenURL(...a) } }), { virtual: true });

import {
  GOOGLE_PLAY_MANAGE_URL,
  GOOGLE_PLAY_SUBSCRIPTIONS_URL,
  isGooglePlaySubscriber,
  openGooglePlayManageSubscriptions,
} from '../app/utils/googlePlayManage';

describe('Google Play Manage Subscription', () => {
  beforeEach(() => mockOpenURL.mockReset());

  it('deep-links to this app and the Android subscription SKU', () => {
    expect(GOOGLE_PLAY_MANAGE_URL).toBe(
      'https://play.google.com/store/account/subscriptions?sku=routecast_vs1&package=com.routecast.app',
    );
  });

  it('opens the SKU link first', async () => {
    mockOpenURL.mockResolvedValue(undefined);
    await expect(openGooglePlayManageSubscriptions()).resolves.toBe(true);
    expect(mockOpenURL).toHaveBeenCalledTimes(1);
    expect(mockOpenURL).toHaveBeenCalledWith(GOOGLE_PLAY_MANAGE_URL);
  });

  it('falls back to the generic Play subscriptions page, and reports failure instead of throwing', async () => {
    mockOpenURL.mockRejectedValueOnce(new Error('x')).mockResolvedValueOnce(undefined);
    await expect(openGooglePlayManageSubscriptions()).resolves.toBe(true);
    expect(mockOpenURL).toHaveBeenLastCalledWith(GOOGLE_PLAY_SUBSCRIPTIONS_URL);
    mockOpenURL.mockReset();
    mockOpenURL.mockRejectedValue(new Error('x'));
    await expect(openGooglePlayManageSubscriptions()).resolves.toBe(false);
  });

  it('is offered only to Android users with an active Google Play subscription', () => {
    const play = { is_premium: true, subscription_provider: 'google' };
    expect(isGooglePlaySubscriber(play, 'android')).toBe(true);
    expect(isGooglePlaySubscriber(play, 'ios')).toBe(false);
    expect(isGooglePlaySubscriber({ ...play, subscription_provider: 'apple' }, 'android')).toBe(false);
    expect(isGooglePlaySubscriber({ ...play, is_premium: false }, 'android')).toBe(false);
    expect(isGooglePlaySubscriber(null, 'android')).toBe(false);
  });
});
