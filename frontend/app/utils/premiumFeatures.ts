/**
 * The premium features that exist in the app today. This is the single source for every
 * "what do I get" list, so the paywall and the Account screen cannot drift apart or advertise
 * something that is not built. The backend's `entitlements` strings include marketing-only
 * entries (export_routes, priority_support, ...) that nothing enforces, so they are never shown.
 */
export const PREMIUM_FEATURES: readonly string[] = [
  'Route Weather Intelligence',
  'Push Weather Alerts',
  'Bridge Height & Truck Restriction Alerts',
  'Truck Parking Finder',
  'Boondocking & Free Camping Tools',
  'Campground & Overnight Parking',
  'Live Weather Radar',
  'Connectivity Forecast',
  'Solar Energy Forecast',
  'Water Budget Advisor',
  'Propane Usage Advisor',
];

export const FREE_FEATURES: readonly string[] = ['Basic Route Weather'];

/** Features to list for the signed-in user: the full premium set only while they have access. */
export function featuresForUser(user?: { is_premium?: boolean | null } | null): readonly string[] {
  return user?.is_premium ? PREMIUM_FEATURES : FREE_FEATURES;
}
