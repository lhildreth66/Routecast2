/**
 * iOS-only RevenueCat wrapper. The SDK starts the purchase; the backend decides
 * entitlement by reading RevenueCat server-side (POST subscription/revenuecat/sync).
 * Android never uses this module (it stays on expo-iap / Google Play).
 */
import { Linking, Platform } from 'react-native';
import { buildUrl } from '../apiConfig';

const IOS_SKUS = ['routecast_monthly', 'routecast_annual'];
const OFFERING_ID = 'default';

export function getRevenueCatIosKey(): string {
  return process.env.EXPO_PUBLIC_REVENUECAT_IOS_API_KEY ?? '';
}

export function isRevenueCatIosEnabled(): boolean {
  return Platform.OS === 'ios' && getRevenueCatIosKey().startsWith('appl_');
}

/** iOS billing always goes through RevenueCat; the unverified StoreKit path is never used. */
export function usesRevenueCatBilling(): boolean {
  return Platform.OS === 'ios';
}

export const REVENUECAT_NOT_CONFIGURED = 'App Store billing is not configured. Please update the app.';

export interface RevenueCatProduct {
  id: string;
  displayPrice: string;
  /** Numeric price in the store currency, used only to derive the annual savings. */
  price?: number;
  title?: string;
  rcPackage: any;
}

export const IOS_MONTHLY_SKU = 'routecast_monthly';
export const IOS_ANNUAL_SKU = 'routecast_annual';

/** Apple's subscription management page; the fallback when the in-app sheet is unavailable. */
export const APPLE_MANAGE_SUBSCRIPTIONS_URL = 'https://apps.apple.com/account/subscriptions';

let configuredFor: string | null | undefined;

function sdk(): any {
  // Required lazily so Android and web bundles never touch the native module.
  return require('react-native-purchases').default;
}

/** Configure once, then bind the SDK to the backend user id (the RevenueCat app user id). */
export async function ensureRevenueCatUser(userId: string): Promise<void> {
  if (!isRevenueCatIosEnabled()) throw new Error(REVENUECAT_NOT_CONFIGURED);
  const Purchases = sdk();
  if (configuredFor === undefined) {
    Purchases.configure({ apiKey: getRevenueCatIosKey(), appUserID: userId });
    configuredFor = userId;
    return;
  }
  if (configuredFor !== userId) {
    await Purchases.logIn(userId);
    configuredFor = userId;
  }
}

export async function loadRevenueCatProducts(userId: string): Promise<RevenueCatProduct[]> {
  await ensureRevenueCatUser(userId);
  const offerings = await sdk().getOfferings();
  const offering = offerings?.all?.[OFFERING_ID] ?? offerings?.current;
  const packages: any[] = offering?.availablePackages ?? [];
  return packages
    .filter((pkg) => IOS_SKUS.includes(pkg?.product?.identifier))
    .map((pkg) => ({
      id: pkg.product.identifier,
      displayPrice: pkg.product.priceString,
      price: typeof pkg.product.price === 'number' ? pkg.product.price : undefined,
      title: pkg.product.title,
      rcPackage: pkg,
    }));
}

export async function purchaseRevenueCatPackage(userId: string, pkg: any): Promise<any> {
  await ensureRevenueCatUser(userId);
  return sdk().purchasePackage(pkg);
}

/**
 * The App Store plans this customer is currently subscribed to. Both
 * products live in one subscription group, so more than one entry means a
 * plan switch produced a duplicate and must be surfaced, never hidden.
 */
export function activeApplePlans(customerInfo: any): string[] {
  const active: unknown = customerInfo?.activeSubscriptions;
  if (!Array.isArray(active)) return [];
  return active.filter((id): id is string => id === IOS_MONTHLY_SKU || id === IOS_ANNUAL_SKU);
}

export async function getActiveApplePlans(userId: string): Promise<string[]> {
  await ensureRevenueCatUser(userId);
  return activeApplePlans(await sdk().getCustomerInfo());
}

/**
 * Open Apple's subscription management. Prefers the in-app StoreKit sheet and
 * falls back to the App Store subscriptions page, so the button always does something.
 */
export async function openAppleManageSubscriptions(userId?: string | null): Promise<void> {
  if (userId && isRevenueCatIosEnabled()) {
    try {
      await ensureRevenueCatUser(userId);
      await sdk().showManageSubscriptions();
      return;
    } catch {
      // fall through to the App Store page
    }
  }
  await Linking.openURL(APPLE_MANAGE_SUBSCRIPTIONS_URL);
}

export async function restoreRevenueCatPurchases(userId: string): Promise<void> {
  await ensureRevenueCatUser(userId);
  await sdk().restorePurchases();
}

export function isUserCancelled(err: any): boolean {
  return Boolean(err?.userCancelled);
}

/** Ask the backend to read the customer's subscription from RevenueCat. Throws unless entitled. */
export async function syncRevenueCatWithBackend(accessToken: string): Promise<void> {
  const response = await fetch(buildUrl('subscription/revenuecat/sync'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${accessToken}` },
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(body?.detail || 'App Store verification failed');
  }
  if (!body?.valid) {
    throw new Error(body?.message || 'App Store entitlement is not active.');
  }
}
