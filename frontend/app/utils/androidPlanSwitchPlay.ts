/**
 * Google Play (expo-iap) implementation of the dependencies used by switchToAnnualOnAndroid.
 * Android only: nothing here runs on iOS or web. Kept separate from androidPlanSwitch.ts so the
 * switch logic stays unit-testable without the native module.
 */
import * as IAP from 'expo-iap';
import {
  ANDROID_ANNUAL_BASE_PLAN,
  ANDROID_PACKAGE_NAME,
  ANDROID_SUBSCRIPTION_SKU,
  AndroidSwitchDeps,
  PlayPurchase,
  findBasePlanOffer,
} from './androidPlanSwitch';
import { verifyGooglePurchaseWithToken } from './pendingPurchase';

const WAIT_FOR_PURCHASE_MS = 25_000;
const POLL_INTERVAL_MS = 1_500;

function toPlayPurchase(p: any): PlayPurchase | null {
  const purchaseToken = p?.purchaseToken ?? p?.purchaseTokenAndroid;
  if (!purchaseToken) return null;
  return { purchaseToken, productId: p?.productId ?? p?.sku ?? p?.id, raw: p };
}

function ownsSubscription(p: any): boolean {
  const id = p?.productId ?? p?.sku ?? p?.id;
  return id === ANDROID_SUBSCRIPTION_SKU;
}

/** Opens the Play connection (idempotent; the billing hook may already have opened it). */
async function ensureConnection(): Promise<void> {
  await IAP.initConnection();
}

/** The subscription product with its base-plan offers, offer-details field name normalised. */
export async function loadPlaySubscriptionProduct(): Promise<any | null> {
  await ensureConnection();
  const fetched = await IAP.fetchProducts({ skus: [ANDROID_SUBSCRIPTION_SKU], type: 'subs' });
  const product: any = (fetched ?? [])[0];
  if (!product) return null;
  return {
    ...product,
    subscriptionOfferDetailsAndroid: product.subscriptionOfferDetailsAndroid ?? product.subscriptionOfferDetails,
  };
}

export function createPlaySwitchDeps(accessToken: string): AndroidSwitchDeps {
  const readOwned = async (): Promise<PlayPurchase[]> => {
    await ensureConnection();
    const list = (await IAP.getAvailablePurchases()) ?? [];
    return list.filter(ownsSubscription).map(toPlayPurchase).filter((p): p is PlayPurchase => !!p);
  };

  return {
    getActivePurchases: readOwned,

    loadAnnualOffer: async () => findBasePlanOffer(await loadPlaySubscriptionProduct(), ANDROID_ANNUAL_BASE_PLAN),

    requestSwitch: async (request) => {
      const result: any = await IAP.requestPurchase(request as any);
      const list = Array.isArray(result) ? result : result ? [result] : [];
      return list.map(toPlayPurchase).filter((p: PlayPurchase | null): p is PlayPurchase => !!p);
    },

    // The replacement purchase may be delivered by the purchase listener after requestPurchase
    // resolves, so listen and poll together until a token other than the old one appears.
    waitForNewPurchase: (oldToken) =>
      new Promise<PlayPurchase | null>((resolve) => {
        let settled = false;
        const finish = (value: PlayPurchase | null) => {
          if (settled) return;
          settled = true;
          clearInterval(timer);
          clearTimeout(deadline);
          sub?.remove?.();
          resolve(value);
        };
        const sub = IAP.purchaseUpdatedListener((event: any) => {
          const p = toPlayPurchase(event);
          if (p && ownsSubscription(event) && p.purchaseToken !== oldToken) finish(p);
        });
        const timer = setInterval(async () => {
          try {
            const next = (await readOwned()).find((p) => p.purchaseToken !== oldToken);
            if (next) finish(next);
          } catch {
            // keep waiting until the deadline
          }
        }, POLL_INTERVAL_MS);
        const deadline = setTimeout(() => finish(null), WAIT_FOR_PURCHASE_MS);
      }),

    finishTransaction: async (purchase) => {
      await IAP.finishTransaction({ purchase: (purchase.raw ?? { purchaseToken: purchase.purchaseToken, productId: purchase.productId }) as any });
    },

    verifyWithBackend: (purchase) =>
      verifyGooglePurchaseWithToken(accessToken, {
        purchaseToken: purchase.purchaseToken,
        productId: ANDROID_SUBSCRIPTION_SKU,
        packageName: ANDROID_PACKAGE_NAME,
      }),
  };
}
