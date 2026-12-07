import {
  annualSavingsPercent,
  getSubscriptionView,
  isApplePremium,
  providerLabel,
} from '../app/utils/subscriptionDisplay';

const future = '2027-01-15T00:00:00+00:00';

const appleMonthly = {
  entitlement_state: 'SUBSCRIPTION_ACTIVE' as const,
  subscription_status: 'active',
  subscription_plan: 'monthly',
  subscription_provider: 'apple',
  subscription_expiration: future,
  subscription_auto_renew: true,
  is_premium: true,
};

describe('Account subscription view', () => {
  it('shows "Premium Active" instead of the raw SUBSCRIPTION_ACTIVE state', () => {
    const view = getSubscriptionView(appleMonthly);
    expect(view.badge.label).toBe('Premium Active');
    // `state` is the internal key; everything the screen renders must be human text.
    const { state, ...rendered } = view;
    expect(state).toBe('SUBSCRIPTION_ACTIVE');
    expect(JSON.stringify(rendered)).not.toMatch(/SUBSCRIPTION_ACTIVE|TRIAL_ACTIVE|FREE_TIER/);
  });

  it('never exposes raw enum names for any state', () => {
    for (const state of ['FREE_TIER', 'TRIAL_ACTIVE', 'SUBSCRIPTION_ACTIVE', 'EXPIRED'] as const) {
      const view = getSubscriptionView({ entitlement_state: state, subscription_provider: 'apple', is_premium: false });
      expect(view.badge.label).not.toMatch(/_/);
    }
    expect(getSubscriptionView(null).badge.label).toBe('Free');
  });

  it('reports plan, provider, renewal date and auto-renew for an Apple monthly subscriber', () => {
    const view = getSubscriptionView(appleMonthly);
    expect(view.planLabel).toBe('Premium Monthly');
    expect(view.providerLabel).toBe('Apple App Store');
    expect(view.autoRenew).toEqual({ label: 'On', on: true });
    expect(view.dateRow).toEqual({ label: 'Renews', value: future });
    expect(view.notices).toEqual([]);
  });

  it('labels the date "Access Ends" and auto-renew Off when the subscription is canceling', () => {
    const view = getSubscriptionView({ ...appleMonthly, subscription_status: 'canceling', subscription_auto_renew: false });
    expect(view.badge.label).toBe('Premium Active');
    expect(view.autoRenew).toEqual({ label: 'Off', on: false });
    expect(view.dateRow?.label).toBe('Access Ends');
  });

  it('derives auto-renew from the canceling status when the provider records no flag (Google/Stripe)', () => {
    const google = { ...appleMonthly, subscription_provider: 'google', subscription_auto_renew: null };
    expect(getSubscriptionView(google).autoRenew?.on).toBe(true);
    expect(getSubscriptionView({ ...google, subscription_status: 'canceling' }).autoRenew?.on).toBe(false);
    expect(getSubscriptionView(google).providerLabel).toBe('Google Play');
  });

  it('does not claim auto-renew for admin grants, expired or free accounts', () => {
    expect(getSubscriptionView({ ...appleMonthly, subscription_provider: 'admin', subscription_auto_renew: null }).autoRenew).toBeNull();
    expect(getSubscriptionView({ entitlement_state: 'EXPIRED', subscription_provider: 'apple', subscription_auto_renew: true }).autoRenew).toBeNull();
    expect(getSubscriptionView({ entitlement_state: 'FREE_TIER' }).autoRenew).toBeNull();
  });

  it('shows the annual plan and a trial end date', () => {
    expect(getSubscriptionView({ ...appleMonthly, subscription_plan: 'yearly' }).planLabel).toBe('Premium Annual');
    const trial = getSubscriptionView({ ...appleMonthly, entitlement_state: 'TRIAL_ACTIVE', subscription_status: 'trialing' });
    expect(trial.badge.label).toBe('Trial Active');
    expect(trial.dateRow?.label).toBe('Trial Ends');
  });

  it('warns about a billing problem and a scheduled plan change, for Apple only', () => {
    const view = getSubscriptionView({ ...appleMonthly, subscription_billing_issue: true, subscription_plan_change_pending: true });
    expect(view.notices).toHaveLength(2);
    expect(view.notices.join(' ')).toMatch(/payment method/);
    expect(view.notices.join(' ')).toMatch(/switch to Annual/);
    const google = getSubscriptionView({ ...appleMonthly, subscription_provider: 'google', subscription_billing_issue: true });
    expect(google.notices).toEqual([]);
  });

  it('keeps long Features text out of the label (copy is short enough to wrap cleanly)', () => {
    expect(getSubscriptionView(appleMonthly).featuresLabel.length).toBeLessThanOrEqual(30);
  });

  it('identifies Apple premium users and labels providers', () => {
    expect(isApplePremium(appleMonthly)).toBe(true);
    expect(isApplePremium({ ...appleMonthly, is_premium: false })).toBe(false);
    expect(isApplePremium({ ...appleMonthly, subscription_provider: 'google' })).toBe(false);
    expect(providerLabel('stripe')).toBe('Stripe');
    expect(providerLabel('unknown')).toBeNull();
    expect(providerLabel(null)).toBeNull();
  });
});

describe('annualSavingsPercent', () => {
  it('is about 50% for $9.99 monthly vs $59.99 annual', () => {
    expect(annualSavingsPercent(9.99, 59.99)).toBe(50);
  });
  it('is null when there is no real saving or data is missing', () => {
    expect(annualSavingsPercent(9.99, 119.88)).toBeNull();
    expect(annualSavingsPercent(9.99, 150)).toBeNull();
    expect(annualSavingsPercent(undefined, 59.99)).toBeNull();
    expect(annualSavingsPercent(9.99, 0)).toBeNull();
  });
});
