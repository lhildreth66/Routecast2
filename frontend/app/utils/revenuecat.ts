/**
 * iOS-only RevenueCat wrapper. The SDK starts the purchase; the backend decides
 * entitlement by reading RevenueCat server-side (POST subscription/revenuecat/sync).
 * Android never uses this module (it stays on expo-iap / Google Play).
 */
import { Platform } from 'react-native';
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
  title?: string;
  rcPackage: any;
}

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
      title: pkg.product.title,
      rcPackage: pkg,
    }));
}

export async function purchaseRevenueCatPackage(userId: string, pkg: any): Promise<void> {
  await ensureRevenueCatUser(userId);
  await sdk().purchasePackage(pkg);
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
