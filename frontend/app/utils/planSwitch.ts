/**
 * Monthly -> Annual switch for existing Apple subscribers. Billing stays with
 * RevenueCat/StoreKit: the SDK performs the change inside the subscription
 * group, and the backend then re-reads RevenueCat to decide entitlement.
 *
 * Safety properties (covered by __tests__/planSwitch.test.ts):
 *  - never purchases when the customer already holds the annual plan;
 *  - a cancelled or failed purchase changes nothing, so premium is never removed
 *    client-side (access is only ever written by the backend);
 *  - a verification failure after a successful purchase is reported as
 *    "pending", not as a lost subscription.
 */
import {
  IOS_ANNUAL_SKU,
  activeApplePlans,
  getActiveApplePlans,
  isUserCancelled,
  purchaseRevenueCatPackage,
  syncRevenueCatWithBackend,
} from './revenuecat';

export type SwitchOutcome =
  | { status: 'ok'; duplicate: boolean }
  | { status: 'already' }
  | { status: 'cancelled' }
  | { status: 'pending'; message: string }
  | { status: 'error'; message: string };

export async function switchToAnnual(args: {
  userId: string;
  accessToken: string;
  annualPackage: any;
}): Promise<SwitchOutcome> {
  const { userId, accessToken, annualPackage } = args;

  try {
    if ((await getActiveApplePlans(userId)).includes(IOS_ANNUAL_SKU)) {
      return { status: 'already' };
    }
  } catch {
    // Could not pre-check; Apple itself refuses to double-purchase a group, so continue.
  }

  let customerInfo: any;
  try {
    const result = await purchaseRevenueCatPackage(userId, annualPackage);
    customerInfo = result?.customerInfo;
  } catch (err: any) {
    if (isUserCancelled(err)) return { status: 'cancelled' };
    return { status: 'error', message: err?.message ?? 'The plan change could not be completed.' };
  }

  const duplicate = activeApplePlans(customerInfo).length > 1;

  try {
    await syncRevenueCatWithBackend(accessToken);
  } catch (err: any) {
    return {
      status: 'pending',
      message:
        (err?.message ? `${err.message} ` : '') +
        'Your App Store purchase went through. Tap Restore Purchases if your plan does not update shortly.',
    };
  }
  return { status: 'ok', duplicate };
}
