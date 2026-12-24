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
// Google Maps calculates its own route without receiving the height, even when RouteCast's route
// was planned for it. The warning is shown before every handoff for a tall vehicle.

/** Vehicle details the Android home screen attaches to a trip (client-side only). */
export type TripVehicle = { height_ft: number | null; trucker_mode: boolean; vehicle_type: string };

export function formatHeight(ft: number) {
  const inches = Math.round(ft * 12);
  return Math.floor(inches / 12) + ' ft ' + (inches % 12) + ' in';
}

const usable = (h: unknown): h is number => typeof h === 'number' && Number.isFinite(h) && h > 0;

/** A trip that needs clearance: it has a vehicle height, or Trucker Mode is on. */
export function isTallTrip(vehicle: TripVehicle | undefined) {
  return usable(vehicle?.height_ft) || !!vehicle?.trucker_mode;
}

/** The trip's vehicle. A saved route may lack it, but the server still says a check was asked for. */
export function tripVehicle(route: { client_vehicle?: TripVehicle; bridge_alerts_enabled?: boolean;
  bridge_clearance_alerts?: { vehicle_height_ft?: unknown }[] } | null | undefined): TripVehicle | undefined {
  if (route?.client_vehicle || !route?.bridge_alerts_enabled) return route?.client_vehicle;
  const h = route.bridge_clearance_alerts?.[0]?.vehicle_height_ft;
  return { height_ft: usable(h) ? h : null, trucker_mode: true, vehicle_type: 'unknown' };
}

export type TallNavigation = { target: 'bridges' | 'directions'; button: string; cardTitle: string; note: string; blocked: boolean; planned: boolean };

/** What Navigate does for a tall vehicle: it stays in RouteCast, because Google Maps would choose its
 * own road. A route with a known low bridge or restriction opens the details, never the directions,
 * and is never called recommended. Null for ordinary trips, which are unchanged. */
export function tallNavigation(route: { client_vehicle?: TripVehicle; bridge_alerts_enabled?: boolean;
  bridge_clearance_alerts?: { margin_ft?: unknown; vehicle_height_ft?: unknown }[]; routing_provider?: string; clearance_status?: string } | null | undefined): TallNavigation | null {
  const vehicle = tripVehicle(route);
  if (!isTallTrip(vehicle)) return null;
  const mine = usable(vehicle?.height_ft) ? 'your ' + formatHeight(vehicle!.height_ft as number) + ' vehicle' : 'your vehicle';
  // Without a height, even a truck route was not planned around one.
  const planned = route?.routing_provider === 'here' && usable(vehicle?.height_ft);
  if (hasClearanceConflict(route?.bridge_clearance_alerts) || route?.clearance_status === 'restriction_detected') {
    // HERE restrictions lie on the route itself; the other check also returns bridges nearby.
    return { target: 'bridges', button: 'Low Bridge: See Details', cardTitle: planned ? 'Do Not Take This Route' : 'Low Bridge On or Near Route', blocked: true, planned,
      note: 'A clearance on or near this route is lower than ' + mine + '. Change your start, destination or stops and search again.' };
  }
  if (route?.routing_provider === 'here' && route.clearance_status !== 'no_known_restriction') {
    return { target: 'directions', button: 'View Directions', cardTitle: 'Check This Route First', blocked: true, planned,
      note: 'This route breaks a road restriction for ' + mine + '. Check it before you drive.' };
  }
  return planned
    ? { target: 'directions', button: 'View Directions', cardTitle: 'Route for Your Vehicle', blocked: false, planned,
        note: 'Planned for ' + mine + '. Map records can miss a bridge, so obey posted clearances.' }
    : { target: 'directions', button: 'View Directions', cardTitle: 'Clearance Not Verified', blocked: false, planned,
        note: 'This route was not planned for ' + mine + '. Watch for low bridges.' };
}

/** True when any returned clearance is below the vehicle height. */
export function hasClearanceConflict(alerts: { margin_ft?: unknown }[] | undefined) {
  return (alerts || []).some(a => typeof a?.margin_ft === 'number' && a.margin_ft < 0);
}

export function navigationClearanceWarning(
  vehicle: TripVehicle | undefined,
  alerts: { margin_ft?: unknown }[] | undefined,
  planned = false,
): { title: string; message: string; confirm: string } | null {
  if (!isTallTrip(vehicle)) return null;
  const h = vehicle?.height_ft;
  // Trucker Mode with an unreadable height still warns: not knowing is no reason to stay quiet.
  const height = usable(h) ? formatHeight(h) + ' vehicle' : 'vehicle';
  const conflict = hasClearanceConflict(alerts);
  return {
    title: conflict ? 'Low bridge on or near this route' : planned ? 'Google Maps ignores your height' : 'Clearance not verified',
    message: (conflict
      ? 'RouteCast found a clearance lower than your ' + height + ' on or near the route it checked.\n\n'
      : planned
        ? 'RouteCast planned this route for your ' + height + '. Google Maps will not follow it.\n\n'
        : 'Bridge and overpass clearance for this trip is not verified for your ' + height + '.\n\n') +
      'Google Maps calculates its own route. It does not receive your vehicle height, and RouteCast has not ' +
      'checked the route Google Maps chooses. It may differ from the route shown here.\n\n' +
      'Follow posted clearance signs and use routing made for your vehicle.',
    confirm: 'I understand, open Google Maps',
  };
}

// ─── Android: route results clearance banner ─────────────────────────────────
// Shown on every trip that has a vehicle height or Trucker Mode. Never green: no map result is a
// confirmation that the route clears the vehicle.
export function routeClearanceBanner(
  vehicle: TripVehicle | undefined,
  alerts: { margin_ft?: unknown }[] | undefined,
  checkEnabled: boolean | undefined,
  checkSucceeded: boolean | undefined,
  route?: { routing_provider?: string; clearance_status?: string },
): { tone: 'danger' | 'warning' | 'info'; title: string; detail: string } | null {
  const h = vehicle?.height_ft;
  const hasHeight = typeof h === 'number' && Number.isFinite(h) && h > 0;
  if (!hasHeight && !vehicle?.trucker_mode) return null;
  const height = hasHeight ? 'your ' + formatHeight(h as number) + ' vehicle' : 'your vehicle';
  if (hasClearanceConflict(alerts) || route?.clearance_status === 'restriction_detected') {
    return { tone: 'danger', title: 'Low bridge on or near this route',
      detail: 'A clearance lower than ' + height + ' is on or near the route RouteCast checked. Do not follow this route until you confirm it avoids that structure. Details are in the Bridges tab.' };
  }
  if (route?.routing_provider === 'here' && hasHeight && route.clearance_status === 'no_known_restriction') {
    return { tone: 'info', title: 'No Known Height Limits', detail: 'This route was planned for ' + height + '. Map records can miss a bridge, so watch for posted clearances.' };
  }
  if (route?.routing_provider === 'here' && route.clearance_status !== 'no_known_restriction') {
    return { tone: 'danger', title: 'Road Restriction on This Route', detail: 'This route breaks a road restriction for ' + height + '. Check it before you drive.' };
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
    // HERE reports restrictions that the route itself breaks.
    const onRoute = a.source === 'here' ||
      (lat != null && lon != null && line.length > 1 && metersToRoute(lat, lon, line) <= ON_ROUTE_METERS);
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
