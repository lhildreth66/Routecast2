import React, { useState, useEffect, useRef } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  ActivityIndicator,
  ScrollView,
  Alert,
  ToastAndroid,
  ActionSheetIOS,
  Linking,
  Platform,
  AppState,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import { useAuth } from '../contexts/AuthContext';
import axios from 'axios';
import { useIosPlans } from './hooks/useIosPlans';
import { getVersionLabel } from './utils/appVersion';
import { switchToAnnual } from './utils/planSwitch';
import {
  openAppleManageSubscriptions,
  restoreRevenueCatPurchases,
  syncRevenueCatWithBackend,
} from './utils/revenuecat';
import { getSubscriptionView } from './utils/subscriptionDisplay';
import { featuresForUser } from './utils/premiumFeatures';
import { InfoRow } from './components/InfoRow';
import { isGooglePlaySubscriber, openGooglePlayManageSubscriptions } from './utils/googlePlayManage';
import { canSwitchToAnnualOnAndroid, switchToAnnualOnAndroid } from './utils/androidPlanSwitch';
import { useAndroidPlans } from './hooks/useAndroidPlans';

const API_BASE = process.env.EXPO_PUBLIC_BACKEND_URL || '';

export default function AccountScreen() {
  const { user, accessToken, isAuthenticated, hasHydrated, isLoading: authLoading, logout, refreshUser } = useAuth();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [logoutLoading, setLogoutLoading] = useState(false);
  const [deleteLoading, setDeleteLoading] = useState(false);
  // Tracks whether the initial profile fetch has settled (success OR failure),
  // so a slow/hanging /auth/me can never trap this screen on the spinner forever.
  const [profileCheckDone, setProfileCheckDone] = useState(false);

  // AuthContext hydration is passive: it restores tokens without calling
  // /auth/me. Screens that need the user object must call refreshUser().
  useEffect(() => {
    if (__DEV__) {
      console.log('[account] mount diagnostic', {
        origin: typeof window !== 'undefined' ? window.location.origin : 'native',
        hasAccessToken: !!accessToken,
        storageKey: 'rc_access_token (web) / accessToken (AsyncStorage)',
        isAuthenticated,
        userIsNull: user === null,
      });
    }
    if (accessToken && !user) {
      refreshUser().finally(() => setProfileCheckDone(true));
    } else {
      setProfileCheckDone(true);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accessToken]);

  const retryProfileLoad = () => {
    setProfileCheckDone(false);
    refreshUser().finally(() => setProfileCheckDone(true));
  };

  // ── iOS subscription actions (Apple / RevenueCat) ─────────────────────────
  // Everything below is gated on Platform.OS === 'ios'; Android and web keep
  // the screen they had, and Google Play billing is never touched from here.
  const isIos = Platform.OS === 'ios';
  const isAppleSubscriber = isIos && user?.subscription_provider === 'apple';
  const plans = useIosPlans(isIos ? user?.user_id : null);
  const [switching, setSwitching] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [managing, setManaging] = useState(false);
  const [subscriptionNotice, setSubscriptionNotice] = useState('');
  const actionInFlight = useRef(false);
  const awaitingManageReturn = useRef(false);

  // Re-read Apple's state through the backend, then reload the profile. Apple
  // changes (auto-renew toggled, plan switched, billing retry) otherwise only
  // reach us via webhook, so the card could show stale renewal details.
  const refreshSubscription = async () => {
    if (isIos && accessToken) {
      try {
        await syncRevenueCatWithBackend(accessToken);
      } catch {
        // No Apple subscription, or RevenueCat is unreachable: keep what the server has.
      }
    }
    try {
      await refreshUser();
    } catch {
      // non-fatal
    }
  };

  useEffect(() => {
    if (!isAppleSubscriber || !accessToken) return undefined;
    refreshSubscription();
    const sub = AppState.addEventListener('change', (next) => {
      if (next === 'active' && awaitingManageReturn.current) {
        awaitingManageReturn.current = false;
        refreshSubscription();
      }
    });
    return () => sub.remove();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isAppleSubscriber, accessToken]);

  const notify = (title: string, message: string) => Alert.alert(title, message);

  // Android / Google Play: subscriptions are managed in the Play Store, never through RevenueCat.
  const isGoogleSubscriber = isGooglePlaySubscriber(user, Platform.OS);
  // Monthly -> Annual on Google Play, using the existing subscription product and base plans.
  const canSwitchAndroid = canSwitchToAnnualOnAndroid(user, Platform.OS);
  const androidPlans = useAndroidPlans(canSwitchAndroid);

  const performSwitchToAnnualAndroid = async () => {
    if (actionInFlight.current || !accessToken) return;
    actionInFlight.current = true;
    setSwitching(true);
    setSubscriptionNotice('');
    try {
      // Required lazily so iOS and web never load the Play-specific module.
      const { createPlaySwitchDeps } = require('./utils/androidPlanSwitchPlay');
      const outcome = await switchToAnnualOnAndroid(createPlaySwitchDeps(accessToken));
      try { await refreshUser(); } catch { /* non-fatal */ }
      if (outcome.status === 'ok') {
        setSubscriptionNotice('You are now on the Annual plan. Google Play applied the unused time on your monthly plan.');
      } else if (outcome.status === 'pending') {
        setSubscriptionNotice(outcome.message);
      } else if (outcome.status === 'unavailable' || outcome.status === 'error') {
        notify('Switch to Annual', outcome.message);
      }
      // 'cancelled': the customer dismissed Google Play's sheet; nothing changed.
    } finally {
      actionInFlight.current = false;
      setSwitching(false);
    }
  };

  const handleSwitchToAnnualAndroid = () => {
    if (actionInFlight.current || !androidPlans.annual) return;
    Alert.alert(
      'Switch to Annual',
      `Switch from Monthly to Annual (${androidPlans.annual.price}/year)? Google Play replaces your monthly plan in place and applies the unused time on it to the annual plan, so you are never charged for both. Google Play will show the exact amount before you confirm.`,
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Continue', onPress: performSwitchToAnnualAndroid },
      ],
    );
  };
  const handleManageGoogleSubscription = async () => {
    if (!(await openGooglePlayManageSubscriptions())) {
      notify('Manage Subscription', 'Open the Google Play Store > Profile > Payments & subscriptions to manage RouteCast.');
    }
  };

  const handleManageSubscription = async () => {
    if (actionInFlight.current) return;
    actionInFlight.current = true;
    setManaging(true);
    awaitingManageReturn.current = true;
    try {
      await openAppleManageSubscriptions(user?.user_id);
    } catch {
      awaitingManageReturn.current = false;
      notify('Manage Subscription', 'Open Settings > Apple ID > Subscriptions to manage RouteCast.');
    } finally {
      actionInFlight.current = false;
      setManaging(false);
    }
  };

  const handleRestorePurchases = async () => {
    if (actionInFlight.current || !user?.user_id || !accessToken) return;
    actionInFlight.current = true;
    setRestoring(true);
    setSubscriptionNotice('');
    try {
      await restoreRevenueCatPurchases(user.user_id);
      await syncRevenueCatWithBackend(accessToken);
      await refreshUser();
      notify('Purchases Restored', 'Your RouteCast Premium subscription is active on this account.');
    } catch (err: any) {
      // A restore that finds nothing must never remove access the server already granted.
      try { await refreshUser(); } catch { /* non-fatal */ }
      notify('Restore Purchases', err?.message || 'No active subscription was found to restore.');
    } finally {
      actionInFlight.current = false;
      setRestoring(false);
    }
  };

  const performSwitchToAnnual = async () => {
    if (actionInFlight.current || !user?.user_id || !accessToken || !plans.annual) return;
    actionInFlight.current = true;
    setSwitching(true);
    setSubscriptionNotice('');
    try {
      const outcome = await switchToAnnual({
        userId: user.user_id,
        accessToken,
        annualPackage: plans.annual.rcPackage,
      });
      try { await refreshUser(); } catch { /* non-fatal */ }
      if (outcome.status === 'ok') {
        setSubscriptionNotice(
          outcome.duplicate
            ? 'You appear to hold both plans. Open Manage Subscription and cancel the one you do not want.'
            : 'Plan change confirmed. Your Premium access continues without interruption.',
        );
      } else if (outcome.status === 'already') {
        setSubscriptionNotice('You are already on the Annual plan.');
      } else if (outcome.status === 'pending' || outcome.status === 'error') {
        setSubscriptionNotice(outcome.message);
      }
    } finally {
      actionInFlight.current = false;
      setSwitching(false);
    }
  };

  const handleSwitchToAnnual = () => {
    if (actionInFlight.current || !plans.annual) return;
    const price = plans.annual.displayPrice;
    Alert.alert(
      'Switch to Annual',
      `Switch from Monthly to Annual (${price}/year)? Apple handles the change and you keep Premium throughout. You will not be charged for both plans.`,
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Switch', onPress: performSwitchToAnnual },
      ],
    );
  };

  // STRIPE DISABLED - Google Play submission - do not delete
  /*
  const handleManageSubscription = async () => {
    if (!user?.subscription_provider || user.subscription_provider !== 'stripe') {
      Alert.alert(
        'Subscription Management',
        'Please manage your subscription through the platform where you subscribed (App Store or Google Play).'
      );
      return;
    }

    setLoading(true);
    setError('');

    try {
      const response = await axios.post(
        `${API_BASE}/api/subscription/portal`,
        {},
        { headers: { Authorization: `Bearer ${accessToken}` } }
      );
      const portalUrl = response.data?.url;

      if (!portalUrl) {
        const message = 'Unable to open subscription portal. Please try again.';
        if (Platform.OS === 'android') {
          ToastAndroid.show(message, ToastAndroid.LONG);
        } else if (Platform.OS === 'web' && typeof window !== 'undefined') {
          window.alert(message);
        } else {
          Alert.alert('Subscription Error', message);
        }
        setError(message);
        return;
      }

      if (Platform.OS === 'web' && typeof window !== 'undefined') {
        const isMobileWeb = /Android|iPhone|iPad|iPod|IEMobile|Opera Mini/i.test(
          window.navigator?.userAgent || ''
        );
        if (isMobileWeb) {
          const popup = window.open(portalUrl, '_blank', 'noopener,noreferrer');
          if (!popup) {
            await Linking.openURL(portalUrl);
          }
        } else {
          window.location.href = portalUrl;
        }
      } else {
        await Linking.openURL(portalUrl);
      }
    } catch (err: any) {
      const message = err.response?.data?.detail || 'Failed to open subscription portal';
      if (Platform.OS === 'android') {
        ToastAndroid.show(message, ToastAndroid.LONG);
      } else if (Platform.OS === 'web' && typeof window !== 'undefined') {
        window.alert(message);
      } else {
        Alert.alert('Subscription Error', message);
      }
      setError(message);
    } finally {
      setLoading(false);
    }
  };
  */

  const performDeleteAccount = async () => {
    setError('');
    setDeleteLoading(true);
    try {
      await axios.delete(`${API_BASE}/api/auth/account`, {
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      await logout();
      router.replace('/login');
    } catch (err: any) {
      const message = err.response?.data?.detail || 'Failed to delete account. Please try again.';
      setError(message);
    } finally {
      setDeleteLoading(false);
    }
  };

  const handleDeleteAccount = () => {
    if (deleteLoading) return;

    const confirmMessage =
      'This will permanently delete your RouteCast account and all associated data. This action cannot be undone.';

    if (Platform.OS === 'web') {
      if (typeof window !== 'undefined' && window.confirm(`Delete Account\n\n${confirmMessage}`)) {
        performDeleteAccount();
      }
      return;
    }

    if (Platform.OS === 'ios') {
      ActionSheetIOS.showActionSheetWithOptions(
        {
          title: 'Delete Account',
          message: confirmMessage,
          options: ['Cancel', 'Delete Account'],
          destructiveButtonIndex: 1,
          cancelButtonIndex: 0,
        },
        (buttonIndex) => {
          if (buttonIndex === 1) {
            performDeleteAccount();
          }
        }
      );
      return;
    }

    Alert.alert(
      'Delete Account',
      confirmMessage,
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Delete Account', style: 'destructive', onPress: performDeleteAccount },
      ]
    );
  };

  const performLogout = async () => {
    setError('');
    setLogoutLoading(true);
    try {
      await logout();
      router.replace('/login');
    } catch {
      setError('Failed to sign out. Please try again.');
    } finally {
      setLogoutLoading(false);
    }
  };

  const handleLogout = () => {
    if (logoutLoading) return;
    __DEV__ && console.log('[account] Sign Out pressed, platform:', Platform.OS);

    // On web, Alert.alert() calls window.confirm() which React Native Web does
    // not reliably wire up callbacks for. Skip the dialog and sign out directly.
    if (Platform.OS === 'web') {
      performLogout();
      return;
    }

    if (Platform.OS === 'ios') {
      ActionSheetIOS.showActionSheetWithOptions(
        {
          title: 'Sign Out',
          message: 'Are you sure you want to sign out?',
          options: ['Cancel', 'Sign Out'],
          destructiveButtonIndex: 1,
          cancelButtonIndex: 0,
        },
        (buttonIndex) => {
          if (buttonIndex === 1) {
            performLogout();
          }
        }
      );
      return;
    }

    Alert.alert(
      'Sign Out',
      'Are you sure you want to sign out?',
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Sign Out', style: 'destructive', onPress: performLogout }
      ]
    );
  };

  const view = getSubscriptionView(user);
  const badge = user ? view.badge : null;
  const versionLabel = getVersionLabel();

  const formatDate = (dateString?: string) => {
    if (!dateString) return 'N/A';
    return new Date(dateString).toLocaleDateString('en-US', {
      year: 'numeric',
      month: 'long',
      day: 'numeric'
    });
  };

  if (!hasHydrated || authLoading || (isAuthenticated && !user && !profileCheckDone)) {
    // Still hydrating or loading the user profile – show a neutral spinner
    // so we never flash "Not Signed In" for an already-authenticated session.
    return (
      <View style={[styles.container, { justifyContent: 'center', alignItems: 'center' }]}>
        <ActivityIndicator size="large" color="#eab308" />
      </View>
    );
  }

  if (isAuthenticated && !user && profileCheckDone) {
    // The profile fetch finished (failed or timed out) without ever giving us
    // a user object. Never trap the user here — Log Out must always work.
    return (
      <View style={styles.container}>
        <SafeAreaView style={styles.safeArea}>
          <View style={styles.notLoggedIn}>
            <View style={styles.notLoggedInContent}>
              <Ionicons name="alert-circle-outline" size={64} color="#ef4444" />
              <Text style={styles.notLoggedInTitle}>Could not load account details</Text>
              <Text style={styles.notLoggedInSubtitle}>
                Check your connection and try again.
              </Text>

              <TouchableOpacity
                style={styles.signInButton}
                onPress={retryProfileLoad}
                data-testid="account-retry-btn"
              >
                <Ionicons name="refresh" size={22} color="#1a1a1a" />
                <Text style={styles.signInButtonText}>RETRY</Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={[styles.logoutButton, logoutLoading && styles.buttonDisabled]}
                onPress={handleLogout}
                disabled={logoutLoading}
                data-testid="logout-btn"
              >
                {logoutLoading ? (
                  <ActivityIndicator size="small" color="#ef4444" />
                ) : (
                  <>
                    <Ionicons name="log-out-outline" size={20} color="#ef4444" />
                    <Text style={styles.logoutButtonText}>Sign Out</Text>
                  </>
                )}
              </TouchableOpacity>
            </View>
          </View>
        </SafeAreaView>
      </View>
    );
  }

  if (!isAuthenticated) {
    return (
      <View style={styles.container}>
        <SafeAreaView style={styles.safeArea}>
          <View style={styles.notLoggedIn}>
            <TouchableOpacity
              style={styles.backButton}
              onPress={() => router.back()}
            >
              <Ionicons name="arrow-back" size={24} color="#fff" />
            </TouchableOpacity>

            <View style={styles.notLoggedInContent}>
              <Ionicons name="person-circle-outline" size={80} color="#52525b" />
              <Text style={styles.notLoggedInTitle}>Not Signed In</Text>
              <Text style={styles.notLoggedInSubtitle}>
                Sign in to manage your account and subscription
              </Text>

              <TouchableOpacity
                style={styles.signInButton}
                onPress={() => router.push('/login')}
                data-testid="account-login-btn"
              >
                <Ionicons name="log-in-outline" size={22} color="#1a1a1a" />
                <Text style={styles.signInButtonText}>SIGN IN</Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={styles.signUpButton}
                onPress={() => router.push('/signup')}
                data-testid="account-signup-btn"
              >
                <Text style={styles.signUpButtonText}>Create Account</Text>
              </TouchableOpacity>
            </View>
          </View>
        </SafeAreaView>
      </View>
    );
  }

  // Unreachable in practice (handled above); narrows `user` for the signed-in view.
  if (!user) return null;

  return (
    <View style={styles.container}>
      <SafeAreaView style={styles.safeArea}>
        <ScrollView
          contentContainerStyle={styles.scrollContent}
          showsVerticalScrollIndicator={false}
        >
          {/* Back Button */}
          <TouchableOpacity
            style={styles.backButton}
            onPress={() => router.back()}
            data-testid="account-back-btn"
          >
            <Ionicons name="arrow-back" size={24} color="#fff" />
          </TouchableOpacity>

          {/* Header */}
          <View style={styles.header}>
            <View style={styles.avatarContainer}>
              <Ionicons name="person" size={40} color="#eab308" />
            </View>
            <Text style={styles.userName}>{user.name || 'Routecast User'}</Text>
            <Text style={styles.userEmail}>{user.email}</Text>
            {badge && (
              <View style={[styles.badge, { backgroundColor: badge.bgColor }]}>
                <Text style={[styles.badgeText, { color: badge.color }]}>{badge.label}</Text>
              </View>
            )}
          </View>

          {/* Subscription Section */}
          <View style={styles.section}>
            <Text style={styles.sectionTitle}>SUBSCRIPTION</Text>
            <View style={styles.card}>
              <InfoRow icon="card" label="Plan" value={view.planLabel} testID="plan-row" />

              <View style={styles.cardDivider} />

              <InfoRow
                icon="pulse"
                label="Status"
                testID="status-row"
                value={
                  <View style={styles.statusContainer}>
                    <View style={[styles.statusDot, { backgroundColor: view.statusColor }]} />
                    <Text style={[styles.cardRowValue, styles.cardRowValueInline, { color: view.statusColor }]}>
                      {view.statusLabel}
                    </Text>
                  </View>
                }
              />

              <View style={styles.cardDivider} />
              <InfoRow icon="layers-outline" label="Features" value={view.featuresLabel} testID="features-row" />

              {view.providerLabel && (
                <>
                  <View style={styles.cardDivider} />
                  <InfoRow icon="storefront-outline" label="Billed Via" value={view.providerLabel} testID="billing-provider-row" />
                </>
              )}

              {view.autoRenew && (
                <>
                  <View style={styles.cardDivider} />
                  <InfoRow
                    icon="refresh-circle-outline"
                    label="Auto-Renew"
                    value={view.autoRenew.label}
                    valueColor={view.autoRenew.on ? '#22c55e' : '#f97316'}
                    testID="auto-renew-row"
                  />
                </>
              )}

              {view.dateRow && (
                <>
                  <View style={styles.cardDivider} />
                  <InfoRow icon="calendar" label={view.dateRow.label} value={formatDate(view.dateRow.value)} testID="renewal-date-row" />
                </>
              )}

              {user.trial_days_remaining !== undefined && user.trial_days_remaining !== null && (
                <>
                  <View style={styles.cardDivider} />
                  <View style={styles.trialRemaining}>
                    <Ionicons name="time" size={18} color="#eab308" />
                    <Text style={styles.trialRemainingText}>
                      {user.trial_days_remaining} days remaining in trial
                    </Text>
                  </View>
                </>
              )}
            </View>

            {view.notices.map((notice) => (
              <View key={notice} style={styles.noticeBox}>
                <Ionicons name="information-circle" size={18} color="#eab308" />
                <Text style={styles.noticeText}>{notice}</Text>
              </View>
            ))}
            {!!subscriptionNotice && (
              <View style={styles.noticeBox} data-testid="subscription-notice">
                <Ionicons name="information-circle" size={18} color="#eab308" />
                <Text style={styles.noticeText}>{subscriptionNotice}</Text>
              </View>
            )}

            {isIos && (
              <>
                {/* Plans: store-priced, never hardcoded */}
                {(plans.monthly || plans.annual) && (
                  <View style={styles.plansCard} data-testid="ios-plans">
                    {[
                      { sku: 'monthly', name: 'Monthly', product: plans.monthly, interval: 'month' },
                      { sku: 'annual', name: 'Annual', product: plans.annual, interval: 'year' },
                    ].map(({ sku, name, product, interval }) => {
                      const isCurrent =
                        !!user.is_premium && user.subscription_provider === 'apple' &&
                        user.subscription_plan === (sku === 'annual' ? 'yearly' : 'monthly');
                      return (
                        <View key={sku} style={styles.planRow}>
                          <View style={styles.planRowText}>
                            <Text style={styles.planRowName}>{name}</Text>
                            {sku === 'annual' && plans.savingsPercent ? (
                              <Text style={styles.planRowSave}>Save ~{plans.savingsPercent}% vs monthly</Text>
                            ) : null}
                          </View>
                          <Text style={styles.planRowPrice}>
                            {product ? `${product.displayPrice}/${interval}` : '—'}
                          </Text>
                          {isCurrent && <Text style={styles.planRowCurrent}>Current</Text>}
                        </View>
                      );
                    })}
                  </View>
                )}

                {isAppleSubscriber &&
                  user.is_premium &&
                  user.subscription_plan === 'monthly' &&
                  !user.subscription_plan_change_pending &&
                  !!plans.annual && (
                    <TouchableOpacity
                      style={[styles.upgradeButton, (switching || restoring) && styles.buttonDisabled]}
                      onPress={handleSwitchToAnnual}
                      disabled={switching || restoring || managing}
                      data-testid="switch-to-annual-btn"
                    >
                      {switching ? (
                        <ActivityIndicator color="#1a1a1a" size="small" />
                      ) : (
                        <>
                          <Ionicons name="swap-horizontal" size={20} color="#1a1a1a" />
                          <Text style={styles.upgradeButtonText}>
                            Switch to Annual{plans.savingsPercent ? ` · Save ~${plans.savingsPercent}%` : ''}
                          </Text>
                        </>
                      )}
                    </TouchableOpacity>
                  )}

                {!user.is_premium && (
                  <TouchableOpacity
                    style={styles.upgradeButton}
                    onPress={() => router.push('/subscription')}
                    data-testid="view-plans-btn"
                  >
                    <Ionicons name="star" size={20} color="#1a1a1a" />
                    <Text style={styles.upgradeButtonText}>View Plans</Text>
                  </TouchableOpacity>
                )}

                {isAppleSubscriber && (
                  <TouchableOpacity
                    style={[styles.manageButton, (managing || switching) && styles.buttonDisabled]}
                    onPress={handleManageSubscription}
                    disabled={managing || switching}
                    data-testid="manage-subscription-btn"
                  >
                    {managing ? (
                      <ActivityIndicator color="#eab308" size="small" />
                    ) : (
                      <>
                        <Ionicons name="settings-outline" size={20} color="#eab308" />
                        <Text style={styles.manageButtonText}>Manage Subscription</Text>
                      </>
                    )}
                  </TouchableOpacity>
                )}

                <TouchableOpacity
                  style={[styles.manageButton, (restoring || switching) && styles.buttonDisabled]}
                  onPress={handleRestorePurchases}
                  disabled={restoring || switching}
                  data-testid="restore-purchases-btn"
                >
                  {restoring ? (
                    <ActivityIndicator color="#eab308" size="small" />
                  ) : (
                    <>
                      <Ionicons name="refresh" size={20} color="#eab308" />
                      <Text style={styles.manageButtonText}>Restore Purchases</Text>
                    </>
                  )}
                </TouchableOpacity>
              </>
            )}
            {canSwitchAndroid && !!androidPlans.annual && (
              <TouchableOpacity
                style={[styles.upgradeButton, switching && styles.buttonDisabled]}
                onPress={handleSwitchToAnnualAndroid}
                disabled={switching}
                data-testid="switch-to-annual-android-btn"
              >
                {switching ? (
                  <ActivityIndicator color="#1a1a1a" size="small" />
                ) : (
                  <>
                    <Ionicons name="swap-horizontal" size={20} color="#1a1a1a" />
                    <Text style={styles.upgradeButtonText}>
                      Switch to Annual{androidPlans.savingsPercent ? ` · Save ~${androidPlans.savingsPercent}%` : ''}
                    </Text>
                  </>
                )}
              </TouchableOpacity>
            )}

            {isGoogleSubscriber && (
              <TouchableOpacity
                style={styles.manageButton}
                onPress={handleManageGoogleSubscription}
                data-testid="manage-google-subscription-btn"
              >
                <Ionicons name="settings-outline" size={20} color="#eab308" />
                <Text style={styles.manageButtonText}>Manage Subscription</Text>
              </TouchableOpacity>
            )}
          </View>

          {/* Account Section */}
          <View style={styles.section}>
            <Text style={styles.sectionTitle}>ACCOUNT</Text>
            <View style={styles.card}>
              <TouchableOpacity style={styles.menuItem}>
                <View style={styles.menuItemLeft}>
                  <Ionicons name="mail" size={22} color="#a1a1aa" />
                  <Text style={styles.menuItemText}>Email</Text>
                </View>
                <View style={styles.menuItemRight}>
                  {user.email_verified ? (
                    <View style={styles.verifiedBadge}>
                      <Ionicons name="checkmark-circle" size={16} color="#22c55e" />
                      <Text style={styles.verifiedText}>Verified</Text>
                    </View>
                  ) : (
                    <TouchableOpacity
                      style={styles.verifyButton}
                      onPress={() => router.push('/verify-email')}
                    >
                      <Text style={styles.verifyButtonText}>Verify</Text>
                    </TouchableOpacity>
                  )}
                </View>
              </TouchableOpacity>

              <View style={styles.cardDivider} />

              <TouchableOpacity style={styles.menuItem}>
                <View style={styles.menuItemLeft}>
                  <Ionicons name="calendar-outline" size={22} color="#a1a1aa" />
                  <Text style={styles.menuItemText}>Member Since</Text>
                </View>
                <Text style={styles.menuItemValue}>
                  {formatDate(user.created_at)}
                </Text>
              </TouchableOpacity>
            </View>
          </View>

          {/* Features Section */}
          <View style={styles.section}>
            <Text style={styles.sectionTitle}>YOUR FEATURES</Text>
            <View style={styles.card}>
              {featuresForUser(user).map((feature, index) => (
                <React.Fragment key={feature}>
                  {index > 0 && <View style={styles.cardDivider} />}
                  <View style={styles.entitlementRow}>
                    <Ionicons name="checkmark-circle" size={20} color="#22c55e" />
                    <Text style={styles.entitlementText}>{feature}</Text>
                  </View>
                </React.Fragment>
              ))}
            </View>
          </View>

          {/* Error Message */}
          {!!error && (
            <View style={styles.errorContainer}>
              <Ionicons name="alert-circle" size={18} color="#ef4444" />
              <Text style={styles.errorText}>{error}</Text>
            </View>
          )}

          {/* Sign Out Button */}
          <TouchableOpacity
            style={[styles.logoutButton, logoutLoading && styles.buttonDisabled]}
            onPress={handleLogout}
            disabled={logoutLoading}
            data-testid="logout-btn"
          >
            {logoutLoading ? (
              <ActivityIndicator size="small" color="#ef4444" />
            ) : (
              <>
                <Ionicons name="log-out-outline" size={22} color="#ef4444" />
                <Text style={styles.logoutButtonText}>Sign Out</Text>
              </>
            )}
          </TouchableOpacity>

          {/* Delete Account */}
          <TouchableOpacity
            style={[styles.deleteAccountButton, deleteLoading && styles.buttonDisabled]}
            onPress={handleDeleteAccount}
            disabled={deleteLoading}
            data-testid="delete-account-btn"
          >
            {deleteLoading ? (
              <ActivityIndicator size="small" color="#6b7280" />
            ) : (
              <>
                <Ionicons name="trash-outline" size={18} color="#6b7280" />
                <Text style={styles.deleteAccountText}>Delete Account</Text>
              </>
            )}
          </TouchableOpacity>
          {!!versionLabel && <Text style={styles.buildLabel}>{versionLabel}</Text>}
        </ScrollView>
      </SafeAreaView>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#0f0f0f',
  },
  safeArea: {
    flex: 1,
  },
  scrollContent: {
    padding: 20,
    paddingTop: 12,
  },
  backButton: {
    width: 44,
    height: 44,
    borderRadius: 12,
    backgroundColor: '#27272a',
    justifyContent: 'center',
    alignItems: 'center',
    marginBottom: 24,
  },
  header: {
    alignItems: 'center',
    marginBottom: 32,
  },
  avatarContainer: {
    width: 80,
    height: 80,
    borderRadius: 40,
    backgroundColor: '#27272a',
    justifyContent: 'center',
    alignItems: 'center',
    marginBottom: 16,
  },
  userName: {
    fontSize: 24,
    fontWeight: '700',
    color: '#ffffff',
    marginBottom: 4,
  },
  userEmail: {
    fontSize: 14,
    color: '#a1a1aa',
    marginBottom: 12,
  },
  badge: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 16,
  },
  badgeText: {
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 0.5,
  },
  section: {
    marginBottom: 24,
  },
  sectionTitle: {
    fontSize: 11,
    fontWeight: '600',
    color: '#6b7280',
    letterSpacing: 1,
    marginBottom: 12,
  },
  card: {
    backgroundColor: '#27272a',
    borderRadius: 12,
    padding: 16,
  },
  cardRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 4,
    gap: 8,
  },
  cardRowLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    flexShrink: 0,
  },
  cardRowLabel: {
    color: '#a1a1aa',
    fontSize: 14,
  },
  // Long values (e.g. the Features text) wrap on the right instead of running
  // under the label: the value shrinks and right-aligns, the label never does.
  cardRowValue: {
    color: '#ffffff',
    fontSize: 14,
    fontWeight: '500',
    flexShrink: 1,
    textAlign: 'right',
    marginLeft: 12,
  },
  cardRowValueInline: {
    marginLeft: 0,
  },
  cardDivider: {
    height: 1,
    backgroundColor: '#3f3f46',
    marginVertical: 12,
  },
  statusContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    flexShrink: 1,
  },
  statusDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  trialRemaining: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: '#422006',
    padding: 10,
    borderRadius: 8,
    marginTop: 4,
  },
  trialRemainingText: {
    color: '#eab308',
    fontSize: 13,
    fontWeight: '500',
  },
  upgradeButton: {
    backgroundColor: '#eab308',
    borderRadius: 10,
    paddingVertical: 14,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    marginTop: 12,
  },
  upgradeButtonText: {
    color: '#1a1a1a',
    fontSize: 14,
    fontWeight: '700',
  },
  manageButton: {
    backgroundColor: '#27272a',
    borderRadius: 10,
    paddingVertical: 14,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    marginTop: 12,
    borderWidth: 1,
    borderColor: '#eab308',
  },
  buttonDisabled: {
    opacity: 0.7,
  },
  noticeBox: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
    backgroundColor: '#422006',
    padding: 12,
    borderRadius: 8,
    marginTop: 12,
  },
  noticeText: {
    color: '#fde68a',
    fontSize: 13,
    flex: 1,
  },
  plansCard: {
    backgroundColor: '#27272a',
    borderRadius: 12,
    padding: 16,
    marginTop: 12,
    gap: 12,
  },
  planRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  planRowText: {
    flex: 1,
  },
  planRowName: {
    color: '#ffffff',
    fontSize: 15,
    fontWeight: '600',
  },
  planRowSave: {
    color: '#22c55e',
    fontSize: 12,
    fontWeight: '600',
    marginTop: 2,
  },
  planRowPrice: {
    color: '#ffffff',
    fontSize: 15,
    fontWeight: '600',
  },
  planRowCurrent: {
    color: '#eab308',
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 0.5,
  },
  manageButtonText: {
    color: '#eab308',
    fontSize: 14,
    fontWeight: '600',
  },
  menuItem: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 4,
  },
  menuItemLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  menuItemText: {
    color: '#a1a1aa',
    fontSize: 14,
  },
  menuItemRight: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  menuItemValue: {
    color: '#ffffff',
    fontSize: 14,
  },
  verifiedBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  verifiedText: {
    color: '#22c55e',
    fontSize: 13,
  },
  verifyButton: {
    backgroundColor: '#eab308',
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 6,
  },
  verifyButtonText: {
    color: '#1a1a1a',
    fontSize: 12,
    fontWeight: '600',
  },
  entitlementRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingVertical: 4,
  },
  entitlementText: {
    color: '#e4e4e7',
    fontSize: 14,
  },
  errorContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: 'rgba(239, 68, 68, 0.15)',
    padding: 12,
    borderRadius: 8,
    marginBottom: 16,
    gap: 8,
  },
  errorText: {
    color: '#ef4444',
    fontSize: 13,
    flex: 1,
  },
  logoutButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingVertical: 16,
    marginTop: 8,
    marginBottom: 40,
  },
  logoutButtonText: {
    color: '#ef4444',
    fontSize: 15,
    fontWeight: '600',
  },
  deleteAccountButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: 12,
    marginBottom: 16,
  },
  deleteAccountText: {
    color: '#6b7280',
    fontSize: 13,
    fontWeight: '500',
  },
  buildLabel: {
    color: '#52525b',
    fontSize: 11,
    textAlign: 'center',
    paddingVertical: 12,
  },
  // Not logged in state
  notLoggedIn: {
    flex: 1,
    padding: 20,
    paddingTop: 12,
  },
  notLoggedInContent: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingBottom: 100,
  },
  notLoggedInTitle: {
    fontSize: 24,
    fontWeight: '700',
    color: '#ffffff',
    marginTop: 20,
    marginBottom: 8,
  },
  notLoggedInSubtitle: {
    fontSize: 14,
    color: '#a1a1aa',
    textAlign: 'center',
    marginBottom: 32,
  },
  signInButton: {
    backgroundColor: '#eab308',
    borderRadius: 10,
    paddingVertical: 16,
    paddingHorizontal: 48,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
    marginBottom: 12,
  },
  signInButtonText: {
    color: '#1a1a1a',
    fontSize: 15,
    fontWeight: '700',
    letterSpacing: 0.5,
  },
  signUpButton: {
    paddingVertical: 12,
  },
  signUpButtonText: {
    color: '#a1a1aa',
    fontSize: 14,
  },
});
