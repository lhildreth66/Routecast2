/**
 * Pure view-model for the Account screen's subscription card. Everything shown
 * there (badge, plan, renewal date, billing provider, auto-renew) is derived
 * from the server's /auth/me payload so the UI never invents state.
 */

export interface SubscriptionUser {
  entitlement_state?: 'FREE_TIER' | 'TRIAL_ACTIVE' | 'SUBSCRIPTION_ACTIVE' | 'EXPIRED';
  subscription_status?: string | null;
  subscription_plan?: string | null;
  subscription_provider?: string | null;
  subscription_expiration?: string | null;
  subscription_auto_renew?: boolean | null;
  subscription_billing_issue?: boolean | null;
  subscription_plan_change_pending?: boolean | null;
  is_premium?: boolean;
}

export interface SubscriptionView {
  state: string;
  badge: { label: string; color: string; bgColor: string };
  planLabel: string;
  statusLabel: string;
  statusColor: string;
  featuresLabel: string;
  providerLabel: string | null;
  /** null when the provider/state has no auto-renew concept (free, expired, admin grant). */
  autoRenew: { label: 'On' | 'Off'; on: boolean } | null;
  /** The one date that matters for the current state, or null when there is none. */
  dateRow: { label: string; value: string } | null;
  notices: string[];
}

const PROVIDER_LABELS: Record<string, string> = {
  apple: 'Apple App Store',
  google: 'Google Play',
  stripe: 'Stripe',
  admin: 'Complimentary',
};

export function providerLabel(provider?: string | null): string | null {
  if (!provider) return null;
  return PROVIDER_LABELS[provider.toLowerCase()] ?? null;
}

export function isApplePremium(user?: SubscriptionUser | null): boolean {
  return Boolean(user?.is_premium && user.subscription_provider === 'apple');
}

export function planName(plan?: string | null): 'Annual' | 'Monthly' | null {
  if (plan === 'yearly') return 'Annual';
  if (plan === 'monthly') return 'Monthly';
  return null;
}

function resolveAutoRenew(user: SubscriptionUser, premium: boolean): SubscriptionView['autoRenew'] {
  if (!premium || user.subscription_provider === 'admin') return null;
  // Apple (via RevenueCat) records the flag explicitly. Other providers only
  // expose it through the "canceling" status.
  if (typeof user.subscription_auto_renew === 'boolean') {
    return user.subscription_auto_renew ? { label: 'On', on: true } : { label: 'Off', on: false };
  }
  const status = (user.subscription_status ?? '').toLowerCase();
  if (status === 'canceling') return { label: 'Off', on: false };
  if (status === 'active' || status === 'trialing') return { label: 'On', on: true };
  return null;
}

export function getSubscriptionView(user?: SubscriptionUser | null): SubscriptionView {
  const none = {
    providerLabel: null,
    autoRenew: null,
    dateRow: null,
    notices: [] as string[],
  };

  if (!user) {
    return {
      state: 'FREE_TIER',
      badge: { label: 'Free', color: '#6b7280', bgColor: '#27272a' },
      planLabel: 'No Active Access',
      statusLabel: 'Blocked',
      featuresLabel: 'Subscribe to use RouteCast features',
      statusColor: '#f97316',
      ...none,
    };
  }

  const state = user.entitlement_state || 'FREE_TIER';
  const premium = state === 'TRIAL_ACTIVE' || state === 'SUBSCRIPTION_ACTIVE';
  const autoRenew = resolveAutoRenew(user, premium);
  const provider = providerLabel(user.subscription_provider);
  const expiration = user.subscription_expiration || null;
  const notices: string[] = [];

  if (premium && user.subscription_billing_issue && user.subscription_provider === 'apple') {
    notices.push(
      'Apple could not collect your last payment. Update your payment method in your Apple ID settings to keep Premium.',
    );
  }
  if (premium && user.subscription_plan_change_pending && user.subscription_provider === 'apple') {
    const target = user.subscription_plan === 'yearly' ? 'Monthly' : 'Annual';
    notices.push(`Your plan will switch to ${target} at your next renewal. You keep Premium until then.`);
  }

  if (state === 'TRIAL_ACTIVE') {
    return {
      state,
      badge: { label: 'Trial Active', color: '#eab308', bgColor: '#422006' },
      planLabel: '7-Day Full Access Trial',
      statusLabel: 'Active',
      featuresLabel: 'All features enabled',
      statusColor: '#eab308',
      providerLabel: provider,
      autoRenew,
      dateRow: expiration ? { label: 'Trial Ends', value: expiration } : null,
      notices,
    };
  }

  if (state === 'SUBSCRIPTION_ACTIVE') {
    const name = planName(user.subscription_plan);
    // "Renews" only when it genuinely renews; a canceling subscription keeps
    // access until the date but does not renew.
    const dateLabel = autoRenew?.on === false ? 'Access Ends' : user.subscription_provider === 'admin' ? 'Access Until' : 'Renews';
    return {
      state,
      badge: { label: 'Premium Active', color: '#22c55e', bgColor: '#14532d' },
      planLabel: name ? `Premium ${name}` : 'Premium',
      statusLabel: 'Active',
      featuresLabel: 'All features enabled',
      statusColor: '#22c55e',
      providerLabel: provider,
      autoRenew,
      dateRow: expiration ? { label: dateLabel, value: expiration } : null,
      notices,
    };
  }

  if (state === 'EXPIRED') {
    return {
      state,
      badge: { label: 'Expired', color: '#f97316', bgColor: '#3f1d08' },
      planLabel: 'Trial/Subscription Ended',
      statusLabel: 'Blocked',
      featuresLabel: 'Subscribe to restore access',
      statusColor: '#f97316',
      providerLabel: provider,
      autoRenew: null,
      dateRow: expiration ? { label: 'Ended', value: expiration } : null,
      notices: [],
    };
  }

  return {
    state,
    badge: { label: 'Free', color: '#6b7280', bgColor: '#27272a' },
    planLabel: 'No Active Access',
    statusLabel: 'Blocked',
    featuresLabel: 'Subscribe to use RouteCast features',
    statusColor: '#f97316',
    ...none,
  };
}

/**
 * Annual savings versus twelve monthly payments, rounded to a whole percent.
 * Derived from the store's own prices so it can never drift from what Apple
 * charges; null when it is not a real saving.
 */
export function annualSavingsPercent(monthlyPrice?: number | null, annualPrice?: number | null): number | null {
  if (!monthlyPrice || !annualPrice || monthlyPrice <= 0 || annualPrice <= 0) return null;
  const percent = Math.round((1 - annualPrice / (monthlyPrice * 12)) * 100);
  return percent > 0 ? percent : null;
}
