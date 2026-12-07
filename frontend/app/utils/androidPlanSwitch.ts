/**
 * Monthly -> Annual switch for existing Google Play subscribers, using the EXISTING subscription
 * product (`routecast_vs1`) and its existing `monthly` / `annual` base plans. No product, base plan
 * or price is created or changed: Google Play performs the replacement in place when the app passes
 * the current purchase token with a replacement mode, and the backend then re-verifies the new
 * purchase token exactly as it does for any purchase (plan is derived from the base plan id).
 *
 * Safety properties (covered by __tests__/androidPlanSwitch.test.ts):
 *  - only offered to an ACTIVE, auto-renewing, Google-billed monthly subscriber (not trialing,
 *    canceling, past due, Apple- or admin-granted);
 *  - the current purchase token is always passed, so Google Play replaces that purchase in place; if
 *    it were missing Play refuses the purchase (item already owned), so a second concurrent
 *    subscription can never be created; Play also rejects "replacing" a plan with itself;
 *  - a cancelled or failed purchase changes nothing; access is only ever written by the backend;
 *  - a backend verification failure after a successful purchase is reported as "pending", not as a
 *    lost subscription, and the purchase is always acknowledged (Google refunds unacknowledged ones).
 */

export const ANDROID_SUBSCRIPTION_SKU = 'routecast_vs1';
export const ANDROID_PACKAGE_NAME = 'com.routecast.app';
export const ANDROID_MONTHLY_BASE_PLAN = 'monthly';
export const ANDROID_ANNUAL_BASE_PLAN = 'annual';

/**
 * Billing Library SubscriptionUpdateParams.ReplacementMode.WITH_TIME_PRORATION (= 1): the change
 * takes effect immediately and the unused time on the monthly plan is credited toward the annual one.
 * It is Google's documented default for upgrades and is valid across different billing periods.
 */
export const REPLACEMENT_MODE_WITH_TIME_PRORATION = 1;

export interface GoogleSubscriber {
  is_premium?: boolean | null;
  subscription_provider?: string | null;
  subscription_status?: string | null;
  subscription_plan?: string | null;
  subscription_auto_renew?: boolean | null;
  subscription_plan_change_pending?: boolean | null;
}

/** Whether the Account screen should offer "Switch to Annual" on this device for this customer. */
export function canSwitchToAnnualOnAndroid(user?: GoogleSubscriber | null, os: string = 'android'): boolean {
  return (
    os === 'android' &&
    !!user?.is_premium &&
    user.subscription_provider === 'google' &&
    user.subscription_status === 'active' &&
    user.subscription_plan === 'monthly' &&
    user.subscription_auto_renew !== false &&
    !user.subscription_plan_change_pending
  );
}

export interface AnnualOffer {
  offerToken: string;
  /** Localised price string from Google Play, e.g. "$59.99". */
  price: string;
  priceMicros: number | null;
}

/** Offer for a base plan, from the Play product. The annual plan never uses the 7-day trial offer. */
export function findBasePlanOffer(product: any, basePlanId: string): AnnualOffer | null {
  const details = product?.subscriptionOfferDetailsAndroid ?? product?.subscriptionOfferDetails;
  if (!Array.isArray(details)) return null;
  const offers = details.filter((o: any) => o?.basePlanId === basePlanId);
  const usable = basePlanId === ANDROID_ANNUAL_BASE_PLAN ? offers.filter((o: any) => o?.offerId !== 'trial7d') : offers;
  const chosen =
    basePlanId === ANDROID_MONTHLY_BASE_PLAN ? usable.find((o: any) => o?.offerId === 'trial7d') ?? usable[0] : usable[0];
  const phases = chosen?.pricingPhases?.pricingPhaseList ?? [];
  const recurring = phases[phases.length - 1];
  if (!chosen?.offerToken || !recurring?.formattedPrice) return null;
  const micros = Number(recurring.priceAmountMicros);
  return { offerToken: chosen.offerToken, price: recurring.formattedPrice, priceMicros: Number.isFinite(micros) ? micros : null };
}

/** The monthly price for the savings figure is the recurring (non-trial) price. */
export function findMonthlyRecurringOffer(product: any): AnnualOffer | null {
  const details = product?.subscriptionOfferDetailsAndroid ?? product?.subscriptionOfferDetails;
  if (!Array.isArray(details)) return null;
  for (const o of details.filter((d: any) => d?.basePlanId === ANDROID_MONTHLY_BASE_PLAN)) {
    const phases = o?.pricingPhases?.pricingPhaseList ?? [];
    const recurring = phases[phases.length - 1];
    if (o?.offerToken && recurring?.formattedPrice) {
      const micros = Number(recurring.priceAmountMicros);
      return { offerToken: o.offerToken, price: recurring.formattedPrice, priceMicros: Number.isFinite(micros) ? micros : null };
    }
  }
  return null;
}

/** The expo-iap request that replaces the current monthly purchase with the annual base plan. */
export function buildAnnualSwitchRequest(offerToken: string, oldPurchaseToken: string) {
  return {
    type: 'subs' as const,
    request: {
      google: {
        skus: [ANDROID_SUBSCRIPTION_SKU],
        subscriptionOffers: [{ sku: ANDROID_SUBSCRIPTION_SKU, offerToken }],
        purchaseTokenAndroid: oldPurchaseToken,
        replacementModeAndroid: REPLACEMENT_MODE_WITH_TIME_PRORATION,
      },
    },
  };
}

export type AndroidSwitchOutcome =
  | { status: 'ok' }
  | { status: 'cancelled' }
  | { status: 'unavailable'; message: string }
  | { status: 'pending'; message: string }
  | { status: 'error'; message: string };

export interface PlayPurchase {
  purchaseToken: string;
  productId?: string;
  raw?: any;
}

/** Everything the switch needs from the outside world, injected so it is testable. */
export interface AndroidSwitchDeps {
  /** Current Play purchase(s) of the subscription product held on this device. */
  getActivePurchases: () => Promise<PlayPurchase[]>;
  /** Annual base-plan offer from the Play product, or null when unavailable. */
  loadAnnualOffer: () => Promise<AnnualOffer | null>;
  /** Launches the Google Play purchase sheet; returns any purchases the call itself reports. */
  requestSwitch: (request: ReturnType<typeof buildAnnualSwitchRequest>) => Promise<PlayPurchase[]>;
  /** Waits (bounded) for a purchase whose token differs from the old one. */
  waitForNewPurchase: (oldToken: string) => Promise<PlayPurchase | null>;
  /** Acknowledges the purchase with Google Play. Failures are tolerated by the caller. */
  finishTransaction: (purchase: PlayPurchase) => Promise<void>;
  /** POST /subscription/verify/google; throws unless the backend confirms an active entitlement. */
  verifyWithBackend: (purchase: PlayPurchase) => Promise<void>;
}

export function isPurchaseCancelled(err: any): boolean {
  const code = String(err?.code ?? '').toLowerCase();
  return code === 'user-cancelled' || code === 'e_user_cancelled' || /user.?cancel/i.test(String(err?.message ?? ''));
}

const PENDING_MESSAGE =
  'Your Google Play purchase went through. Open the Subscription screen and tap Restore Purchases if your plan does not update shortly.';

export async function switchToAnnualOnAndroid(deps: AndroidSwitchDeps): Promise<AndroidSwitchOutcome> {
  let current: PlayPurchase | undefined;
  try {
    const purchases = await deps.getActivePurchases();
    current = purchases.find((p) => !!p.purchaseToken);
  } catch (err: any) {
    return { status: 'error', message: err?.message ?? 'Could not read your Google Play subscription.' };
  }
  if (!current) {
    return {
      status: 'error',
      message: 'No active Google Play subscription was found on this device. Sign in to Google Play with the account that subscribed, then try again.',
    };
  }

  let offer: AnnualOffer | null;
  try {
    offer = await deps.loadAnnualOffer();
  } catch {
    offer = null;
  }
  if (!offer) {
    return { status: 'unavailable', message: 'The annual plan is unavailable from Google Play right now. Please try again later.' };
  }

  const oldToken = current.purchaseToken;
  let reported: PlayPurchase[] = [];
  try {
    reported = await deps.requestSwitch(buildAnnualSwitchRequest(offer.offerToken, oldToken));
  } catch (err: any) {
    if (isPurchaseCancelled(err)) return { status: 'cancelled' };
    return { status: 'error', message: err?.message ?? 'The plan change could not be completed.' };
  }

  let next = (reported ?? []).find((p) => !!p.purchaseToken && p.purchaseToken !== oldToken) ?? null;
  if (!next) {
    try {
      next = await deps.waitForNewPurchase(oldToken);
    } catch {
      next = null;
    }
  }
  if (!next) {
    // Google may still be processing; the backend learns of the change from Play's own notification.
    return { status: 'pending', message: PENDING_MESSAGE };
  }

  try {
    await deps.finishTransaction(next);
  } catch {
    // Already acknowledged (e.g. by the billing hook's listener) or retried on next launch.
  }

  try {
    await deps.verifyWithBackend(next);
  } catch (err: any) {
    return { status: 'pending', message: (err?.message ? `${err.message} ` : '') + PENDING_MESSAGE };
  }
  return { status: 'ok' };
}
