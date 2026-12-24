import { decodePolyline } from './polyline';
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
    title: conflict ? 'Low bridge on or near this route' : 'Clearance not verified',
    message: (conflict
      ? 'RouteCast found a clearance lower than your ' + height + ' vehicle on or near the route it checked.\n\n'
      : 'Bridge and overpass clearance for this trip is not verified for your ' + height + ' vehicle.\n\n') +
      'Google Maps calculates its own route. It does not receive your vehicle height, and RouteCast has not ' +
      'checked the route Google Maps chooses. It may differ from the route shown here.\n\n' +
      'Follow posted clearance signs and use routing made for your vehicle.',
    confirm: 'I understand, open Google Maps',
  };
}

// ─── Android: route results clearance banner ─────────────────────────────────
// Shown on every trip that has a vehicle height or Trucker Mode. Never green: until routes are
// planned for vehicle height, no result is a confirmation that the route clears the vehicle.
export function routeClearanceBanner(
  vehicle: TripVehicle | undefined,
  alerts: { margin_ft?: unknown }[] | undefined,
  checkEnabled: boolean | undefined,
  checkSucceeded: boolean | undefined,
): { tone: 'danger' | 'warning'; title: string; detail: string } | null {
  const h = vehicle?.height_ft;
  const hasHeight = typeof h === 'number' && Number.isFinite(h) && h > 0;
  if (!hasHeight && !vehicle?.trucker_mode) return null;
  const height = hasHeight ? 'your ' + formatHeight(h as number) + ' vehicle' : 'your vehicle';
  if (hasClearanceConflict(alerts)) {
    return { tone: 'danger', title: 'Low bridge on or near this route',
      detail: 'A clearance lower than ' + height + ' is on or near the route RouteCast checked. Do not follow this route until you confirm it avoids that structure. Details are in the Bridges tab.' };
  }
  const list = alerts || [];
  const reason = !hasHeight
    ? 'No vehicle height was sent, so no clearance check was possible.'
    : checkEnabled !== true || checkSucceeded !== true
      ? 'The bridge check did not complete for this trip.'
      : list.length
        ? 'Clearances found near this route are listed in the Bridges tab. This route was not planned for ' + height + '.'
        : 'No low-clearance records were found, but map records can be incomplete and this route was not planned for ' + height + '.';
  return { tone: 'warning', title: 'Clearance Not Verified', detail: reason + ' Watch for posted clearances.' };
}

// ─── Android: bridge list presentation ───────────────────────────────────────
// The backend reports each tagged clearance at the middle point of the tagged road segment.
// A point within ON_ROUTE_METERS of the route line confirms the route uses that road. A larger
// distance does NOT prove the route avoids the bridge (the route may use another part of a
// long segment), so such entries are "near this route", never "avoided".

export const ON_ROUTE_METERS = 30;
export type BridgeSeverity = 'too_low' | 'tight' | 'low' | 'higher' | 'unknown';
export type BridgeRow = {
  name: string;
  clearance_ft: number | null;
  vehicle_height_ft: number | null;
  margin_ft: number | null;
  severity: BridgeSeverity;
  placement: 'on_route' | 'near_route';
  distance_text: string;
};

const SEVERITY_RANK: Record<BridgeSeverity, number> = { too_low: 0, tight: 1, low: 2, unknown: 3, higher: 4 };
export const SEVERITY_TEXT: Record<BridgeSeverity, string> = {
  too_low: 'Too low for your vehicle',
  tight: 'Less than 1 ft of margin',
  low: 'Less than 2 ft of margin',
  higher: 'Posted clearance above your vehicle height',
  unknown: 'Margin unknown',
};

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

function metersToRoute(lat: number, lon: number, line: [number, number][]) {
  const kx = 111320 * Math.cos(lat * Math.PI / 180), ky = 111320;
  let best = Infinity;
  for (let i = 0; i + 1 < line.length; i++) {
    const ax = line[i][1] * kx, ay = line[i][0] * ky, bx = line[i + 1][1] * kx, by = line[i + 1][0] * ky;
    const px = lon * kx, py = lat * ky, dx = bx - ax, dy = by - ay;
    const t = dx === 0 && dy === 0 ? 0 : Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)));
    best = Math.min(best, Math.hypot(px - (ax + t * dx), py - (ay + t * dy)));
  }
  return best;
}

export function distanceText(miles: unknown) {
  const d = num(miles);
  if (d == null) return 'Distance unknown';
  return d < 0.1 ? 'Within 0.1 mi of the start' : d.toFixed(1) + ' mi from the start';
}

export function severityOf(margin: number | null): BridgeSeverity {
  if (margin == null) return 'unknown';
  if (margin < 0) return 'too_low';
  if (margin < 1) return 'tight';
  if (margin < 2) return 'low';
  return 'higher';
}

/** Rows for the Bridges tab: most severe first, then on-route before nearby, then by distance. */
export function classifyBridges(alerts: Record<string, unknown>[] | undefined, routeGeometry: unknown): BridgeRow[] {
  const line = decodePolyline(routeGeometry, 6);
  const rows = (alerts || []).map(a => {
    const clearance = num(a.clearance_ft), vehicle = num(a.vehicle_height_ft);
    const margin = num(a.margin_ft) ?? (clearance != null && vehicle != null ? clearance - vehicle : null);
    const lat = num(a.latitude), lon = num(a.longitude);
    const onRoute = lat != null && lon != null && line.length > 1 && metersToRoute(lat, lon, line) <= ON_ROUTE_METERS;
    return {
      row: {
        name: typeof a.bridge_name === 'string' && a.bridge_name.trim() ? a.bridge_name.trim() : 'Unnamed structure',
        clearance_ft: clearance, vehicle_height_ft: vehicle, margin_ft: margin,
        severity: severityOf(margin), placement: onRoute ? 'on_route' : 'near_route',
        distance_text: distanceText(a.distance_miles),
      } as BridgeRow,
      miles: num(a.distance_miles) ?? Infinity,
    };
  });
  rows.sort((x, y) => SEVERITY_RANK[x.row.severity] - SEVERITY_RANK[y.row.severity] ||
    (x.row.placement === y.row.placement ? 0 : x.row.placement === 'on_route' ? -1 : 1) || x.miles - y.miles);
  return rows.map(r => r.row);
}

// ─── Android: directions to a place from facility screens ────────────────────
// No RouteCast route exists here: Google Maps plans the whole trip. Any saved profile that
// needs clearance (Trucker Mode or RV) gets the warning, including one whose saved height is
// missing or invalid. Ordinary profiles open directions as before.
export function placeDirectionsWarning(profile: { trucker_mode: boolean; vehicle_type: string } | null,
  heightFt: number | null): { title: string; message: string; confirm: string } | null {
  if (!profile || !(profile.trucker_mode || profile.vehicle_type === 'rv')) return null;
  const vehicle = heightFt != null ? 'your ' + formatHeight(heightFt) + ' vehicle' : 'your vehicle';
  return {
    title: 'Clearance not verified',
    message: (heightFt == null
      ? 'No valid vehicle height is saved. Enter it on the home screen for clearance checks.\n\n' : '') +
      'Google Maps will plan its own route to this place. It does not receive ' +
      (heightFt != null ? 'your vehicle height' : 'any vehicle height') +
      ', and RouteCast has not checked that route for low bridges or other clearance limits for ' + vehicle + '.\n\n' +
      'Follow posted clearance signs and use routing made for your vehicle.',
    confirm: 'I understand, open Google Maps',
  };
}
