import { Linking } from 'react-native';

const PACKAGE_NAME = 'com.routecast.app';
const SUBSCRIPTION_SKU = 'routecast_vs1';

/** Google's documented deep link to a single subscription in the Play Store "Subscriptions" page. */
export const GOOGLE_PLAY_MANAGE_URL = `https://play.google.com/store/account/subscriptions?sku=${SUBSCRIPTION_SKU}&package=${PACKAGE_NAME}`;

/** Fallback when the SKU-specific link cannot open: the generic Play subscriptions page. */
export const GOOGLE_PLAY_SUBSCRIPTIONS_URL = 'https://play.google.com/store/account/subscriptions';

/** Android only: opens Google Play subscription management; never throws. Returns whether a page opened. */
export async function openGooglePlayManageSubscriptions(): Promise<boolean> {
  for (const url of [GOOGLE_PLAY_MANAGE_URL, GOOGLE_PLAY_SUBSCRIPTIONS_URL]) {
    try {
      await Linking.openURL(url);
      return true;
    } catch {
      // try the next, more generic link
    }
  }
  return false;
}

export function isGooglePlaySubscriber(
  user?: { is_premium?: boolean | null; subscription_provider?: string | null } | null,
  os: string = 'android',
): boolean {
  return os === 'android' && Boolean(user?.is_premium && user.subscription_provider === 'google');
}
