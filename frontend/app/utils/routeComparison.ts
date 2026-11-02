/**
 * Pure helpers for the Android "Compare Routes" feature. No React/React Native
 * imports here so this logic is directly unit-testable; route.tsx and
 * RouteComparisonMap.tsx consume these functions and types.
 */
import { decodePolyline } from './polyline';

export interface RouteGeometryOption {
  index: number;
  route_geometry: string;
  distance_miles: number;
  duration_minutes: number;
}

export interface RouteWeatherRisk {
  route_index: number;
  distance_miles: number;
  duration_minutes: number;
  risk_score: number;
  risk_level: string;
  hazard_count: number;
  severe_weather: boolean;
  worst_road_condition: string | null;
  vehicle_restriction_checked: boolean;
  vehicle_restriction_blocked: boolean;
  uncertain: boolean;
  uncertainty_reason: string | null;
  eta_adjusted: boolean;
  forecast_horizon_limited: boolean;
  summary: string;
}

export interface WeatherRerouteAssessment {
  schema_version: number;
  routes: RouteWeatherRisk[];
  recommended_route_index: number | null;
  reroute_recommended: boolean;
  message: string;
  uncertain: boolean;
}

export type RouteBadge =
  | { kind: 'lower_risk'; pointsBetter: number }
  | { kind: 'restricted' }
  | { kind: 'uncertain' }
  | { kind: 'none' };

export interface RouteOption {
  index: number; // 0 = primary/current route
  label: string;
  routeGeometry: string;
  distanceMiles: number;
  durationMinutes: number;
  addedDistanceMiles: number | null; // null for the primary route
  addedDurationMinutes: number | null;
  risk: RouteWeatherRisk | null; // null when weather_reroute is unavailable
  badge: RouteBadge;
}

export interface RouteWeatherResponseLike {
  route_geometry?: string | null;
  total_distance_miles?: number | null;
  total_duration_minutes?: number | null;
  route_alternatives?: RouteGeometryOption[] | null;
  weather_reroute?: WeatherRerouteAssessment | null;
}

const MAX_ALTERNATES = 3;

function findRisk(weatherReroute: WeatherRerouteAssessment | null | undefined, routeIndex: number): RouteWeatherRisk | null {
  if (!weatherReroute || !Array.isArray(weatherReroute.routes)) return null;
  return weatherReroute.routes.find((r) => r.route_index === routeIndex) ?? null;
}

function resolveBadge(
  routeIndex: number,
  risk: RouteWeatherRisk | null,
  weatherReroute: WeatherRerouteAssessment | null | undefined
): RouteBadge {
  if (routeIndex === 0 || !weatherReroute || !risk) return { kind: 'none' };
  if (weatherReroute.recommended_route_index === routeIndex) {
    const primaryRisk = findRisk(weatherReroute, 0);
    const pointsBetter = primaryRisk ? risk.risk_score - primaryRisk.risk_score : 0;
    return { kind: 'lower_risk', pointsBetter };
  }
  if (risk.vehicle_restriction_blocked) return { kind: 'restricted' };
  if (risk.uncertain) return { kind: 'uncertain' };
  return { kind: 'none' };
}

function safeNumber(value: unknown, fallback: number = 0): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

/** Builds the unified list of route options (primary + up to 3 alternates) the UI renders.
 * Defensive against malformed/partial backend data: never throws, skips entries that are
 * missing geometry, and falls back numeric fields to 0 rather than rendering "NaN". */
export function buildRouteOptions(data: RouteWeatherResponseLike): RouteOption[] {
  const options: RouteOption[] = [];

  if (data?.route_geometry) {
    const risk = findRisk(data.weather_reroute, 0);
    options.push({
      index: 0,
      label: 'Current Route',
      routeGeometry: data.route_geometry,
      distanceMiles: safeNumber(data.total_distance_miles),
      durationMinutes: safeNumber(data.total_duration_minutes),
      addedDistanceMiles: null,
      addedDurationMinutes: null,
      risk,
      badge: resolveBadge(0, risk, data.weather_reroute),
    });
  }

  const primaryDistance = safeNumber(data?.total_distance_miles);
  const primaryDuration = safeNumber(data?.total_duration_minutes);
  const alternatives = Array.isArray(data?.route_alternatives) ? data.route_alternatives : [];

  for (const alt of alternatives.slice(0, MAX_ALTERNATES)) {
    if (!alt?.route_geometry || typeof alt.route_geometry !== 'string') continue;
    const altIndex = safeNumber(alt.index, options.length);
    const distanceMiles = safeNumber(alt.distance_miles);
    const durationMinutes = safeNumber(alt.duration_minutes);
    const risk = findRisk(data?.weather_reroute, altIndex);
    options.push({
      index: altIndex,
      label: `Route ${altIndex + 1}`,
      routeGeometry: alt.route_geometry,
      distanceMiles,
      durationMinutes,
      addedDistanceMiles: distanceMiles - primaryDistance,
      addedDurationMinutes: durationMinutes - primaryDuration,
      risk,
      badge: resolveBadge(altIndex, risk, data?.weather_reroute),
    });
  }

  return options;
}

/** Mirrors the backend's own fallback text — never invent a different message client-side. */
export function getComparisonStatusMessage(weatherReroute: WeatherRerouteAssessment | null | undefined): string {
  if (!weatherReroute) return 'Weather-risk comparison unavailable.';
  return weatherReroute.message || 'No safer alternate route found.';
}

export function formatAddedDistance(miles: number | null): string {
  if (miles === null) return 'Current route';
  if (Math.abs(miles) < 0.5) return 'Same distance';
  const rounded = Math.round(Math.abs(miles));
  return miles > 0 ? `+${rounded} mi` : `-${rounded} mi`;
}

export function formatAddedDuration(minutes: number | null): string {
  if (minutes === null) return '';
  if (Math.abs(minutes) < 1) return 'Same time';
  const rounded = Math.round(Math.abs(minutes));
  return minutes > 0 ? `+${rounded} min` : `-${rounded} min`;
}

export function getRiskLevelColor(level: string | null | undefined): string {
  switch (level) {
    case 'low': return '#22c55e';
    case 'moderate': return '#eab308';
    case 'high': return '#f97316';
    case 'extreme': return '#ef4444';
    default: return '#6b7280';
  }
}

/** Fixed, accessible palette for up to 4 routes (primary + up to 3 alternates) — distinct hues
 * plus a numbered marker, never color alone. Teal was chosen as the 4th color for maximum
 * distinguishability from the existing blue/orange/purple set, including for common color-vision
 * deficiencies, and to avoid clashing with the green/red already used for risk badges elsewhere. */
export const ROUTE_COLORS = ['#2563eb', '#f97316', '#a855f7', '#14b8a6'];

// Shaping-only budget: auto-generated points along the selected route's road path used purely
// to bias Google Maps' routing engine. Required user-entered stops are never counted against or
// displaced by this budget — see buildNavigationWaypoints.
export const MAX_SHAPING_WAYPOINTS = 3;

/**
 * Picks up to `maxCount` interior points (excludes the first/last, which are
 * already the origin/destination) evenly spaced along the decoded route, to
 * bias — not force — Google Maps' own routing toward the selected road path.
 */
export function pickIntermediateWaypoints(coords: [number, number][], maxCount: number = MAX_SHAPING_WAYPOINTS): [number, number][] {
  if (coords.length <= 2) return [];
  const interior = coords.slice(1, -1);
  if (interior.length <= maxCount) return interior;

  const step = interior.length / (maxCount + 1);
  const picked: [number, number][] = [];
  for (let i = 1; i <= maxCount; i++) {
    picked.push(interior[Math.min(interior.length - 1, Math.round(i * step) - 1)]);
  }
  return picked;
}

/**
 * Combines required user-entered stops (always preserved, in their original order) with a
 * budget-limited number of auto-generated shaping points from the selected route's road path.
 * Shaping points only fill whatever budget remains after every required stop is included —
 * they never replace, reorder, or omit a required stop.
 */
export function buildNavigationWaypoints(
  requiredStops: string[],
  routeCoords: [number, number][],
  maxShaping: number = MAX_SHAPING_WAYPOINTS
): string[] {
  const stops = requiredStops.filter((s) => !!s && s.trim().length > 0);
  const shapingBudget = Math.max(0, maxShaping - stops.length);
  const shapingPoints = shapingBudget > 0
    ? pickIntermediateWaypoints(routeCoords, shapingBudget).map(([lat, lon]) => `${lat},${lon}`)
    : [];
  return [...stops, ...shapingPoints];
}

/**
 * Builds a Google Maps web Directions URL with optional waypoints (addresses and/or "lat,lng"
 * strings, in order). Google computes its own route through these points — this is a best-effort
 * bias, never a guarantee the exact selected road path will be followed.
 */
export function buildGoogleMapsDirectionsUrl(origin: string, destination: string, waypoints: string[]): string {
  const params = new URLSearchParams({
    api: '1',
    origin,
    destination,
    travelmode: 'driving',
  });
  if (waypoints.length > 0) {
    params.set('waypoints', waypoints.join('|'));
  }
  return `https://www.google.com/maps/dir/?${params.toString()}`;
}

export { decodePolyline };

