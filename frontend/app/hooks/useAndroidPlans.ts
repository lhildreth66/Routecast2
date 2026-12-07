import { useEffect, useState } from 'react';
import { Platform } from 'react-native';
import {
  ANDROID_ANNUAL_BASE_PLAN,
  AnnualOffer,
  findBasePlanOffer,
  findMonthlyRecurringOffer,
} from '../utils/androidPlanSwitch';
import { annualSavingsPercent } from '../utils/subscriptionDisplay';

export interface AndroidPlans {
  monthly: AnnualOffer | null;
  annual: AnnualOffer | null;
  savingsPercent: number | null;
  loading: boolean;
}

/**
 * Google Play prices for the Account screen's plan switch. Only queries Play when `enabled`
 * (an eligible monthly subscriber on Android); otherwise it never touches the store, so
 * the Account screen cannot affect Google Play billing for anyone else.
 */
export function useAndroidPlans(enabled: boolean): AndroidPlans {
  const active = enabled && Platform.OS === 'android';
  const [plans, setPlans] = useState<Omit<AndroidPlans, 'loading'>>({ monthly: null, annual: null, savingsPercent: null });
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!active) return undefined;
    let cancelled = false;
    setLoading(true);
    // Required lazily so iOS and web bundles never load the Play-specific module.
    const { loadPlaySubscriptionProduct } = require('../utils/androidPlanSwitchPlay');
    loadPlaySubscriptionProduct()
      .then((product: any) => {
        if (cancelled) return;
        const monthly = findMonthlyRecurringOffer(product);
        const annual = findBasePlanOffer(product, ANDROID_ANNUAL_BASE_PLAN);
        setPlans({
          monthly,
          annual,
          savingsPercent: annualSavingsPercent(
            monthly?.priceMicros != null ? monthly.priceMicros / 1_000_000 : null,
            annual?.priceMicros != null ? annual.priceMicros / 1_000_000 : null,
          ),
        });
      })
      .catch(() => {
        if (!cancelled) setPlans({ monthly: null, annual: null, savingsPercent: null });
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [active]);

  return { ...plans, loading };
}
