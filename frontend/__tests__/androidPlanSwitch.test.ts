import * as fs from 'fs';
import * as path from 'path';
import {
  ANDROID_PACKAGE_NAME,
  ANDROID_SUBSCRIPTION_SKU,
  AndroidSwitchDeps,
  REPLACEMENT_MODE_WITH_TIME_PRORATION,
  buildAnnualSwitchRequest,
  canSwitchToAnnualOnAndroid,
  findBasePlanOffer,
  findMonthlyRecurringOffer,
  isPurchaseCancelled,
  switchToAnnualOnAndroid,
} from '../app/utils/androidPlanSwitch';

const phase = (formattedPrice: string, micros: number) => ({ formattedPrice, priceAmountMicros: String(micros), billingPeriod: 'P1M' });
// Shaped like the real Play product: one subscription, two base plans, monthly has a 7-day trial offer.
const PRODUCT = {
  id: 'routecast_vs1',
  subscriptionOfferDetailsAndroid: [
    { basePlanId: 'monthly', offerId: 'trial7d', offerToken: 'tok-monthly-trial', pricingPhases: { pricingPhaseList: [phase('Free', 0), phase('$9.99', 9_990_000)] } },
    { basePlanId: 'monthly', offerId: null, offerToken: 'tok-monthly', pricingPhases: { pricingPhaseList: [phase('$9.99', 9_990_000)] } },
    { basePlanId: 'annual', offerId: 'trial7d', offerToken: 'tok-annual-trial', pricingPhases: { pricingPhaseList: [phase('Free', 0), phase('$59.99', 59_990_000)] } },
    { basePlanId: 'annual', offerId: null, offerToken: 'tok-annual', pricingPhases: { pricingPhaseList: [phase('$59.99', 59_990_000)] } },
  ],
};

const monthlyActive = {
  is_premium: true, subscription_provider: 'google', subscription_status: 'active', subscription_plan: 'monthly',
  subscription_auto_renew: true, subscription_plan_change_pending: false,
};

describe('who is offered the switch', () => {
  it('only an active, auto-renewing, Google-billed monthly subscriber on Android', () => {
    expect(canSwitchToAnnualOnAndroid(monthlyActive, 'android')).toBe(true);
    expect(canSwitchToAnnualOnAndroid({ ...monthlyActive, subscription_auto_renew: null }, 'android')).toBe(true); // unknown renewal still eligible
  });

  it.each([
    ['iOS device', monthlyActive, 'ios'],
    ['web', monthlyActive, 'web'],
    ['Apple-billed', { ...monthlyActive, subscription_provider: 'apple' }, 'android'],
    ['admin grant', { ...monthlyActive, subscription_provider: 'admin' }, 'android'],
    ['legacy Stripe customer', { ...monthlyActive, subscription_provider: 'stripe' }, 'android'],
    ['already annual', { ...monthlyActive, subscription_plan: 'yearly' }, 'android'],
    ['in the free trial', { ...monthlyActive, subscription_status: 'trialing' }, 'android'],
    ['canceling', { ...monthlyActive, subscription_status: 'canceling', subscription_auto_renew: false }, 'android'],
    ['auto-renew off', { ...monthlyActive, subscription_auto_renew: false }, 'android'],
    ['past due', { ...monthlyActive, subscription_status: 'past_due', is_premium: false }, 'android'],
    ['plan change already pending', { ...monthlyActive, subscription_plan_change_pending: true }, 'android'],
    ['not premium', { ...monthlyActive, is_premium: false }, 'android'],
  ] as [string, any, string][])('is NOT offered to: %s', (_n, user, os) => {
    expect(canSwitchToAnnualOnAndroid(user, os)).toBe(false);
  });

  it('handles a missing user', () => {
    expect(canSwitchToAnnualOnAndroid(null)).toBe(false);
    expect(canSwitchToAnnualOnAndroid(undefined)).toBe(false);
  });
});

describe('uses only the existing Google Play product and base plans', () => {
  it('targets the existing subscription SKU and the existing annual base plan offer, never the trial offer', () => {
    const offer = findBasePlanOffer(PRODUCT, 'annual')!;
    expect(offer.offerToken).toBe('tok-annual'); // not 'tok-annual-trial': switching must not grant a free trial
    expect(offer.price).toBe('$59.99');
    expect(offer.priceMicros).toBe(59_990_000);
  });

  it('shows the recurring monthly price (not the free trial phase) for the savings figure', () => {
    const monthly = findMonthlyRecurringOffer(PRODUCT)!;
    expect(monthly.price).toBe('$9.99');
    expect(monthly.priceMicros).toBe(9_990_000);
  });

  it('is unavailable (null) when Play does not return the annual plan, instead of guessing a price', () => {
    expect(findBasePlanOffer({ subscriptionOfferDetailsAndroid: [] }, 'annual')).toBeNull();
    expect(findBasePlanOffer(null, 'annual')).toBeNull();
    expect(findBasePlanOffer({ subscriptionOfferDetailsAndroid: [{ basePlanId: 'annual', offerToken: 'x', pricingPhases: { pricingPhaseList: [] } }] }, 'annual')).toBeNull();
  });

  it('keeps the SKU constant identical to the one the purchase hook buys', () => {
    const hook = fs.readFileSync(path.resolve(__dirname, '../app/hooks/useBilling.native.ts'), 'utf8');
    expect(hook).toContain(`const ANDROID_SUBSCRIPTION_SKU = '${ANDROID_SUBSCRIPTION_SKU}'`);
    expect(ANDROID_PACKAGE_NAME).toBe('com.routecast.app');
  });

  it('introduces no other Google Play product id anywhere in the switch code', () => {
    const src = ['androidPlanSwitch.ts', 'androidPlanSwitchPlay.ts'].map((f) => fs.readFileSync(path.resolve(__dirname, '../app/utils', f), 'utf8')).join('\n');
    const ids = new Set((src.match(/routecast_[a-z0-9_]+/g) || []));
    expect([...ids]).toEqual(['routecast_vs1']);
  });
});

describe('the request sent to Google Play', () => {
  it('replaces the CURRENT purchase in place (old token + time-proration) with the annual offer', () => {
    const req = buildAnnualSwitchRequest('tok-annual', 'OLD-TOKEN');
    expect(req).toEqual({
      type: 'subs',
      request: {
        google: {
          skus: ['routecast_vs1'],
          subscriptionOffers: [{ sku: 'routecast_vs1', offerToken: 'tok-annual' }],
          purchaseTokenAndroid: 'OLD-TOKEN',
          replacementModeAndroid: REPLACEMENT_MODE_WITH_TIME_PRORATION,
        },
      },
    });
    expect(REPLACEMENT_MODE_WITH_TIME_PRORATION).toBe(1); // Billing Library WITH_TIME_PRORATION
  });
});

describe('cancellation detection', () => {
  it('recognises expo-iap and Play cancellation errors', () => {
    expect(isPurchaseCancelled({ code: 'user-cancelled' })).toBe(true);
    expect(isPurchaseCancelled({ code: 'E_USER_CANCELLED' })).toBe(true);
    expect(isPurchaseCancelled({ message: 'User cancelled the purchase' })).toBe(true);
    expect(isPurchaseCancelled({ message: 'Network error' })).toBe(false);
  });
});

function deps(over: Partial<AndroidSwitchDeps> = {}): AndroidSwitchDeps & { calls: string[] } {
  const calls: string[] = [];
  const base: AndroidSwitchDeps = {
    getActivePurchases: async () => { calls.push('owned'); return [{ purchaseToken: 'OLD' }]; },
    loadAnnualOffer: async () => { calls.push('offer'); return { offerToken: 'tok-annual', price: '$59.99', priceMicros: 59_990_000 }; },
    requestSwitch: async () => { calls.push('request'); return [{ purchaseToken: 'NEW', productId: 'routecast_vs1' }]; },
    waitForNewPurchase: async () => { calls.push('wait'); return null; },
    finishTransaction: async () => { calls.push('finish'); },
    verifyWithBackend: async () => { calls.push('verify'); },
  };
  return Object.assign({ ...base, ...over }, { calls });
}

describe('switchToAnnualOnAndroid', () => {
  it('happy path: replace, acknowledge, then verify the NEW token with the backend', async () => {
    const d = deps();
    const verified: string[] = [];
    d.verifyWithBackend = async (p) => { verified.push(p.purchaseToken); };
    expect(await switchToAnnualOnAndroid(d)).toEqual({ status: 'ok' });
    expect(d.calls).toEqual(['owned', 'offer', 'request', 'finish']);
    expect(verified).toEqual(['NEW']);
  });

  it('passes the current token and the annual offer token to Google Play', async () => {
    let sent: any;
    await switchToAnnualOnAndroid(deps({ requestSwitch: async (r) => { sent = r; return [{ purchaseToken: 'NEW' }]; } }));
    expect(sent.request.google.purchaseTokenAndroid).toBe('OLD');
    expect(sent.request.google.subscriptionOffers[0].offerToken).toBe('tok-annual');
  });

  it('a cancelled Play sheet changes nothing: no acknowledge, no backend call', async () => {
    const d = deps({ requestSwitch: async () => { throw { code: 'user-cancelled' }; } });
    expect(await switchToAnnualOnAndroid(d)).toEqual({ status: 'cancelled' });
    expect(d.calls).not.toContain('finish');
    expect(d.calls).not.toContain('verify');
  });

  it('a purchase error changes nothing and reports the message', async () => {
    const d = deps({ requestSwitch: async () => { throw new Error('Item already owned'); } });
    expect(await switchToAnnualOnAndroid(d)).toEqual({ status: 'error', message: 'Item already owned' });
    expect(d.calls).not.toContain('verify');
  });

  it('never opens the purchase sheet when the annual plan is unavailable from Play', async () => {
    const d = deps({ loadAnnualOffer: async () => null });
    expect((await switchToAnnualOnAndroid(d)).status).toBe('unavailable');
    expect(d.calls).not.toContain('request');
    const failing = deps({ loadAnnualOffer: async () => { throw new Error('offline'); } });
    expect((await switchToAnnualOnAndroid(failing)).status).toBe('unavailable');
    expect(failing.calls).not.toContain('request');
  });

  it('never opens the purchase sheet without a current Play purchase (so a second subscription cannot be created)', async () => {
    const none = deps({ getActivePurchases: async () => [] });
    const out: any = await switchToAnnualOnAndroid(none);
    expect(out.status).toBe('error');
    expect(out.message).toMatch(/Google Play/);
    expect(none.calls).not.toContain('request');
    const broken = deps({ getActivePurchases: async () => { throw new Error('billing unavailable'); } });
    expect((await switchToAnnualOnAndroid(broken)).status).toBe('error');
    expect(broken.calls).not.toContain('request');
  });

  it('when Play reports the new purchase late, waits for it and still acknowledges and verifies', async () => {
    const d = deps({ requestSwitch: async () => [], waitForNewPurchase: async () => ({ purchaseToken: 'LATE' }) });
    const verified: string[] = [];
    d.verifyWithBackend = async (p) => { verified.push(p.purchaseToken); };
    expect((await switchToAnnualOnAndroid(d)).status).toBe('ok');
    expect(verified).toEqual(['LATE']);
  });

  it('ignores a purchase that still carries the OLD token (not a completed change)', async () => {
    const d = deps({ requestSwitch: async () => [{ purchaseToken: 'OLD' }], waitForNewPurchase: async () => null });
    const out = await switchToAnnualOnAndroid(d);
    expect(out.status).toBe('pending');
    expect(d.calls).not.toContain('verify');
  });

  it('no new purchase in time is "pending" (Play will notify the backend), never an error or a lost subscription', async () => {
    const out: any = await switchToAnnualOnAndroid(deps({ requestSwitch: async () => [], waitForNewPurchase: async () => null }));
    expect(out.status).toBe('pending');
    expect(out.message).toMatch(/Restore Purchases/);
  });

  it('a backend verification failure after a successful purchase is "pending" and the purchase was still acknowledged', async () => {
    const d = deps({ verifyWithBackend: async () => { throw new Error('Google Play verification unavailable'); } });
    const out: any = await switchToAnnualOnAndroid(d);
    expect(out.status).toBe('pending');
    expect(out.message).toMatch(/verification unavailable/);
    expect(d.calls).toContain('finish');
  });

  it('an acknowledge failure (already acknowledged elsewhere) does not stop verification', async () => {
    const d = deps({ finishTransaction: async () => { throw new Error('already acknowledged'); } });
    const verified: string[] = [];
    d.verifyWithBackend = async (p) => { verified.push(p.purchaseToken); };
    expect((await switchToAnnualOnAndroid(d)).status).toBe('ok');
    expect(verified).toEqual(['NEW']);
  });
});
