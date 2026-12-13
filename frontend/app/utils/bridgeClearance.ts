export type BridgeClearanceDisplayState = 'has_alerts' | 'could_not_verify' | 'confirmed_clear' | 'not_checked';

/** Decides which of the four Bridge Height Hazards tab states to show. A route with zero
 * bridge_clearance_alerts must NEVER be shown as "confirmed clear" unless the backend's own
 * bridge_check_succeeded flag confirms the lookup actually completed -- an Overpass
 * outage/timeout produces the exact same empty array as a genuine zero-bridges result, and
 * only bridge_check_succeeded tells them apart. */
export function getBridgeClearanceDisplayState(
  hasAlerts: boolean,
  bridgeAlertsEnabled: boolean | undefined,
  bridgeCheckSucceeded: boolean | undefined
): BridgeClearanceDisplayState {
  if (hasAlerts) return 'has_alerts';
  if (!bridgeAlertsEnabled) return 'not_checked';
  if (!bridgeCheckSucceeded) return 'could_not_verify';
  return 'confirmed_clear';
}
