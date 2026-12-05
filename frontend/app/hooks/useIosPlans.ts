import { useCallback, useEffect, useState } from 'react';
import { Platform } from 'react-native';
import {
  IOS_ANNUAL_SKU,
  IOS_MONTHLY_SKU,
  RevenueCatProduct,
  isRevenueCatIosEnabled,
  loadRevenueCatProducts,
} from '../utils/revenuecat';
import { annualSavingsPercent } from '../utils/subscriptionDisplay';

export interface IosPlans {
  monthly?: RevenueCatProduct;
  annual?: RevenueCatProduct;
  savingsPercent: number | null;
  loading: boolean;
  error: string | null;
  reload: () => void;
}

/**
 * Store-priced monthly/annual plans for the Account screen.
 *
 * iOS only. On Android and web it never touches the store, so Google Play
 * billing (useBilling) is unaffected by the Account screen.
 */
export function useIosPlans(userId?: string | null): IosPlans {
  const enabled = Platform.OS === 'ios' && isRevenueCatIosEnabled() && !!userId;
  const [products, setProducts] = useState<RevenueCatProduct[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);

  useEffect(() => {
    if (!enabled || !userId) return undefined;
    let cancelled = false;
    setLoading(true);
    setError(null);
    loadRevenueCatProducts(userId)
      .then((loaded) => {
        if (!cancelled) setProducts(loaded);
      })
      .catch((e: any) => {
        if (!cancelled) setError(e?.message ?? 'App Store prices are unavailable.');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [enabled, userId, nonce]);

  const reload = useCallback(() => setNonce((n) => n + 1), []);
  const monthly = products.find((p) => p.id === IOS_MONTHLY_SKU);
  const annual = products.find((p) => p.id === IOS_ANNUAL_SKU);
  return {
    monthly,
    annual,
    savingsPercent: annualSavingsPercent(monthly?.price, annual?.price),
    loading,
    error,
    reload,
  };
}
