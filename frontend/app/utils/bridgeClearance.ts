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

/** Preserve the pre-repair empty panel on other platforms. */
export function bridgePanel(os: string, hasAlerts: boolean, enabled: boolean | undefined,
  succeeded: boolean | undefined, warnings: number) {
  if (os === 'android') return getBridgeClearanceDisplayState(hasAlerts, enabled, succeeded);
  if (hasAlerts) return 'has_alerts';
  return warnings ? 'legacy_warnings' : 'legacy_empty';
}

// ─── Android: Google Maps handoff warning ─────────────────────────────────────
// RouteCast does not yet plan routes for vehicle height, and Google Maps calculates its own
// route without receiving the height. No trip with a vehicle height is ever "verified" for
// clearance, so the warning is shown before every handoff when a height was supplied.

/** Vehicle details the Android home screen attaches to a trip (client-side only). */
export type TripVehicle = { height_ft: number | null; trucker_mode: boolean; vehicle_type: string };

export function formatHeight(ft: number) {
  const inches = Math.round(ft * 12);
  return Math.floor(inches / 12) + ' ft ' + (inches % 12) + ' in';
}

/** True when any returned clearance is below the vehicle height. */
export function hasClearanceConflict(alerts: { margin_ft?: unknown }[] | undefined) {
  return (alerts || []).some(a => typeof a?.margin_ft === 'number' && a.margin_ft < 0);
}

export function navigationClearanceWarning(
  vehicle: TripVehicle | undefined,
  alerts: { margin_ft?: unknown }[] | undefined,
): { title: string; message: string; confirm: string } | null {
  const h = vehicle?.height_ft;
  if (typeof h !== 'number' || !Number.isFinite(h) || h <= 0) return null;
  const height = formatHeight(h);
  const conflict = hasClearanceConflict(alerts);
  return {
    title: conflict ? 'Low bridge on this route' : 'Clearance not verified',
    message: (conflict
      ? 'RouteCast found a clearance lower than your ' + height + ' vehicle on the route it checked.\n\n'
      : 'Bridge and overpass clearance for this trip is not verified for your ' + height + ' vehicle.\n\n') +
      'Google Maps calculates its own route. It does not receive your vehicle height, and RouteCast has not ' +
      'checked the route Google Maps chooses. It may differ from the route shown here.\n\n' +
      'Follow posted clearance signs and use routing made for your vehicle.',
    confirm: 'I understand, open Google Maps',
  };
}
