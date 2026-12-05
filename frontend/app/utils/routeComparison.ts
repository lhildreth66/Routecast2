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
  generation_method?: string;
}

export interface HazardExposure {
  alert_id: string;
  event: string;
  severity: string;
  exposure_miles: number;
  exposure_minutes: number;
  exposure_method: 'polygon_intersection' | 'zone_only_uncertain';
  entry_mile: number | null;
  temporally_relevant: boolean;
  shared_with_all_routes: boolean;
  weight: number;
  /** Raw NWS GeoJSON polygon/MultiPolygon for map display. Only ever present when
   * exposure_method === 'polygon_intersection' (never for a zone-only/unconfirmed hazard) —
   * backend already validates type/coordinates before sending this. Absent on older backend
   * versions or when validation failed; always optional, never required for correctness. */
  geometry?: Record<string, any> | null;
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
  hazard_exposures?: HazardExposure[];
}

export interface WeatherRerouteAssessment {
  schema_version: number;
  routes: RouteWeatherRisk[];
  recommended_route_index: number | null;
  reroute_recommended: boolean;
  message: string;
  uncertain: boolean;
  comparison_outcome?: string; // 'lower_risk_found' | 'no_lower_risk_found' | 'insufficient_evidence'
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
  generationMethod: string; // 'primary' for index 0; backend's generation_method otherwise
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
  // Require comparison_outcome === 'lower_risk_found' explicitly, not just a matching
  // recommended_route_index — keeps this badge permanently in sync with getRecommendedOption/
  // getRouteLabel's "Safest" label, which both require the same full condition. The backend
  // never sets recommended_route_index without this outcome today, but this must never be
  // allowed to silently drift out of sync with the "Safest" label shown elsewhere.
  if (weatherReroute.recommended_route_index === routeIndex && weatherReroute.comparison_outcome === 'lower_risk_found') {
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

/** Compares two encoded route polylines to determine whether they represent the same
 * physical road path \u2014 used for duplicate detection, since distance/duration alone cannot
 * distinguish two genuinely different roads that happen to be a similar length. Exact string
 * match is checked first (cheapest, catches literal duplicate provider data); otherwise a
 * handful of evenly-spaced points along each decoded path are compared, and only flagged as
 * the same route when every sampled point stays within a small tolerance of the other path at
 * the equivalent position along its length. This is a coarse sanity check, not navigation-grade
 * precision \u2014 it only needs to tell "same road" from "different road," not exact alignment. */
export function isSameRouteGeometry(geometryA: string, geometryB: string, samplePoints: number = 6): boolean {
  if (geometryA === geometryB) return true;
  const coordsA = decodePolyline(geometryA);
  const coordsB = decodePolyline(geometryB);
  if (coordsA.length < 2 || coordsB.length < 2) return false;

  const TOLERANCE_DEGREES = 0.005; // roughly a few hundred meters at mid-latitudes

  for (let i = 0; i < samplePoints; i++) {
    const t = i / (samplePoints - 1);
    const pointA = coordsA[Math.min(coordsA.length - 1, Math.round(t * (coordsA.length - 1)))];
    const pointB = coordsB[Math.min(coordsB.length - 1, Math.round(t * (coordsB.length - 1)))];
    const dist = Math.hypot(pointA[0] - pointB[0], pointA[1] - pointB[1]);
    if (dist > TOLERANCE_DEGREES) return false;
  }
  return true;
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
      generationMethod: 'primary',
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
    // Dedup by actual route path, not mileage/duration alone — two genuinely different roads
    // can coincidentally have similar distance and travel time, and must never be collapsed
    // into one card. Compared only against other alternates, never the primary.
    const isDuplicateRoute = options.some(
      (o) => o.index !== 0 && isSameRouteGeometry(o.routeGeometry, alt.route_geometry)
    );
    if (isDuplicateRoute) continue;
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
      generationMethod: alt.generation_method || 'mapbox_alternative',
    });
  }

  return options;
}

/** Mirrors the backend's own fallback text — never invent a different message client-side. */
export function getComparisonStatusMessage(weatherReroute: WeatherRerouteAssessment | null | undefined): string {
  if (!weatherReroute) return 'Weather-risk comparison unavailable.';
  return weatherReroute.message || 'No safer alternate route found.';
}

/** True only when there is POSITIVE evidence this route is safe to recommend as a practical
 * fallback — never the absence of evidence. Excludes: no risk evaluation at all (risk is
 * null), an unevaluated/uncertain route, a vehicle restriction that was never actually
 * checked, and a confirmed vehicle-restriction conflict. Mirrors the same eligibility bar the
 * backend already applies to its own alternate-route candidates (select_weather_reroute), so
 * the frontend fallback never recommends something the backend itself would have excluded. */
function isEligibleForRecommendation(option: RouteOption): boolean {
  const risk = option.risk;
  if (!risk) return false;
  if (risk.uncertain) return false;
  if (risk.vehicle_restriction_checked === false) return false;
  if (risk.vehicle_restriction_blocked) return false;
  return true;
}

/** The single option to show prominently at the top: the backend-confirmed safer alternative
 * when one was actually found (comparison_outcome === 'lower_risk_found'), otherwise whichever
 * EVALUATED, ELIGIBLE route is genuinely quickest — never a blind assumption that the
 * original/primary route is automatically best. Falls back to the primary route only when
 * there is no evaluation data at all to reason from (weatherReroute absent, or nothing passed
 * eligibility), which remains the honest default in that case. */
export function getRecommendedOption(options: RouteOption[], weatherReroute: WeatherRerouteAssessment | null | undefined): RouteOption | null {
  if (options.length === 0) return null;
  if (weatherReroute?.comparison_outcome === 'lower_risk_found' && weatherReroute.recommended_route_index !== null) {
    const found = options.find((o) => o.index === weatherReroute.recommended_route_index);
    if (found) return found;
  }
  if (weatherReroute) {
    const eligible = options.filter(isEligibleForRecommendation);
    if (eligible.length > 0) {
      return eligible.reduce((a, b) => (b.durationMinutes < a.durationMinutes ? b : a), eligible[0]);
    }
  }
  return options.find((o) => o.index === 0) ?? options[0];
}

/** One concise, honest sentence explaining why this specific route is recommended — never
 * claims a weather-exposure win that wasn't actually confirmed, and never dresses up an
 * unevaluated/uncertain route as a confirmed safe choice. */
export function getRecommendationReason(
  recommended: RouteOption | null,
  weatherReroute: WeatherRerouteAssessment | null | undefined,
  hasAlternates: boolean
): string {
  if (!recommended) return '';
  if (!weatherReroute) {
    return hasAlternates
      ? 'Weather-risk comparison is unavailable for this trip; showing the available route.'
      : 'This is the only available route for this trip.';
  }
  if (recommended.risk?.uncertain) {
    return 'Weather evaluation for this route could not be fully completed, so it is not confirmed safer — showing the most practical available route.';
  }
  if (weatherReroute.comparison_outcome === 'lower_risk_found' && weatherReroute.recommended_route_index === recommended.index) {
    return 'This route has the lowest assessed weather exposure among the routes evaluated.';
  }
  if (!hasAlternates) {
    return 'This is the only available route for this trip.';
  }
  return 'No alternate route showed a confirmed weather-risk improvement, so this is the quickest practical eligible route for this trip.';
}

/** Every option except whichever one is currently shown as "recommended" — these go in the
 * collapsed "See Other Options" section. */
export function getOtherOptions(options: RouteOption[], recommended: RouteOption | null): RouteOption[] {
  if (!recommended) return options;
  return options.filter((o) => o.index !== recommended.index);
}

/** Meaningful label for a route card. Never calls anything "Safest" unless it is actually the
 * backend-confirmed recommendation — a non-recommended alternate is labeled by what's
 * objectively true about it (fastest, shortest, lowest weather exposure, restricted, or
 * uncertain) rather than reusing a safety claim that wasn't established for it.
 *
 * Every superlative (Fastest/Shortest/Lowest Weather Exposure) is judged against EVERY
 * option, including the current/recommended route — never just the leftover alternates.
 * Otherwise a route that is objectively slower/longer/more exposed than the current route
 * could still win "Fastest"/"Shortest" purely because the current route was excluded from
 * the comparison pool (the exact bug this replaces). Each superlative can only ever be
 * awarded to a single route (ties broken by first occurrence), so no two cards can ever
 * claim the same label. A route that doesn't uniquely win any measured tradeoff is labeled
 * by its own actual position ("Alternative Route N") rather than a reused generic phrase. */
export function getRouteLabel(option: RouteOption, allOptions: RouteOption[], recommended: RouteOption | null): string {
  if (recommended && option.index === recommended.index) {
    return option.index === 0 ? 'Current Route' : 'Safest Route';
  }
  if (option.index === 0) return 'Current Route';
  // Disqualifying/uncertain conditions take priority over any superlative — a restricted or
  // unevaluated route must never be labeled as though speed/distance were its defining trait.
  if (option.badge.kind === 'restricted') return 'Restricted Route';
  if (option.badge.kind === 'uncertain') return 'Uncertain Route';

  const fastest = allOptions.reduce((a, b) => (b.durationMinutes < a.durationMinutes ? b : a), allOptions[0]);
  if (option.index === fastest.index) return 'Fastest Route';

  const shortest = allOptions.reduce((a, b) => (b.distanceMiles < a.distanceMiles ? b : a), allOptions[0]);
  if (option.index === shortest.index) return 'Shortest Route';

  const lowestExposure = allOptions.reduce(
    (a, b) => (getRouteExposureMiles(b.risk) < getRouteExposureMiles(a.risk) ? b : a),
    allOptions[0]
  );
  if (option.index === lowestExposure.index) return 'Lowest Weather Exposure Route';

  return `Alternative Route ${option.index + 1}`;
}

/** Plain-English comparison vs. the recommended option, e.g. "28 minutes longer and 14 miles
 * farther" — reuses the same added-distance/duration numbers already computed relative to the
 * primary route when comparing against the primary, or computes fresh deltas otherwise. */
export function formatComparisonSentence(option: RouteOption, recommended: RouteOption | null): string {
  if (!recommended || option.index === recommended.index) return '';
  const durDiff = Math.round(option.durationMinutes - recommended.durationMinutes);
  const distDiff = Math.round(option.distanceMiles - recommended.distanceMiles);

  const durPart = durDiff === 0
    ? 'the same time'
    : `${Math.abs(durDiff)} minute${Math.abs(durDiff) === 1 ? '' : 's'} ${durDiff > 0 ? 'longer' : 'shorter'}`;
  const distPart = distDiff === 0
    ? 'the same distance'
    : `${Math.abs(distDiff)} mile${Math.abs(distDiff) === 1 ? '' : 's'} ${distDiff > 0 ? 'farther' : 'shorter'}`;

  return `${durPart} and ${distPart}`;
}

/** Total miles of real, measured exposure to relevant hazards (not a bare alert count) — sums
 * exposure_miles across every temporally-relevant hazard, including 0 for zone-only/unconfirmed
 * ones (never fabricated). */
export function getRouteExposureMiles(risk: RouteWeatherRisk | null | undefined): number {
  return getAllRelevantAdvisories(risk).reduce((sum, h) => sum + (h.exposure_miles || 0), 0);
}

/** Label for the single, always-visible navigation button. Deliberately just two states,
 * independent of which specific route-type label a card shows — "Recommended" when the
 * driver is navigating whatever RouteCast actually recommends, "Selected" the moment they've
 * deliberately chosen anything else, so the button text itself never implies a universal
 * guarantee for a route the driver picked themselves. */
export function getNavigationButtonLabel(selected: RouteOption, allOptions: RouteOption[], recommended: RouteOption | null): string {
  if (recommended && selected.index === recommended.index) return 'Navigate Recommended Route';
  return 'Navigate Selected Route';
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

/** A route whose weather evaluation timed out or failed must never be displayed as the
 * maximum-danger "Extreme" level — that would be a fabricated worst-case value standing in
 * for "we don't know". Checks `uncertain` first, before ever reading risk_level/hazard_count,
 * which is what actually carried the fabricated "extreme" value from the backend previously. */
export function getRiskLabelText(risk: RouteWeatherRisk): string {
  if (risk.uncertain) return 'Risk: Unknown — evaluation unavailable';
  const label = risk.risk_level.charAt(0).toUpperCase() + risk.risk_level.slice(1);
  return risk.hazard_count > 0
    ? `Risk: ${label} · ${risk.hazard_count} hazard${risk.hazard_count === 1 ? '' : 's'}`
    : `Risk: ${label}`;
}

/** Color to pair with getRiskLabelText's text — never the alarming "extreme" red for an
 * uncertain/unevaluated route. */
export function getRiskLabelColor(risk: RouteWeatherRisk): string {
  return getRiskLevelColor(risk.uncertain ? null : risk.risk_level);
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
/**
 * Google's native Android "Navigate" intent (google.navigation:q=...) supports an optional
 * avoid= parameter (tolls|highways|ferries) that directly matches how an alternate route was
 * generated server-side. Returns null when there's no equivalent avoid-preference (e.g. a
 * generic Mapbox alternative with no specific avoidance rule) — callers must fall back to the
 * waypoint-biased web Directions URL (and keep the "may not exactly match" disclaimer) in that
 * case, since this is the only generation method with a genuine native-intent guarantee.
 */
export function getMapsAvoidParam(generationMethod: string): 'tolls' | 'highways' | null {
  if (generationMethod === 'exclude_toll') return 'tolls';
  if (generationMethod === 'exclude_motorway') return 'highways';
  return null;
}

/** Sentinel strings meaning "use the phone's real GPS location", not a geocoded address. None
 * of RouteCast's current trip-entry screens produce this value today, but the navigation
 * handoff must still do the right thing if a "Current Location" origin is ever introduced —
 * it must result in real GPS navigation, never be silently geocoded as a literal address. */
export function isCurrentLocationOrigin(origin: string | null | undefined): boolean {
  if (!origin) return false;
  const normalized = origin.trim().toLowerCase();
  return normalized === 'current location' || normalized === 'my location';
}

/** Android's native `google.navigation:` intent — the ONLY supported mechanism that launches
 * Google Maps directly into LIVE, voice-guided turn-by-turn navigation. It has no origin
 * parameter at all (it always starts from the device's real GPS position), so it must never
 * be used for a manually entered origin — that's the exact bug fixed in a8c92beb. It is the
 * correct choice ONLY when the RouteCast origin IS the device's current location, since in
 * that case "start from wherever the phone is" is precisely what the user asked for. The
 * Google Maps web Directions URL (buildGoogleMapsDirectionsUrl) is Google's documented trip
 * "preview" mechanism — it always shows a reviewable route with a manual Start button and
 * never auto-launches live navigation, which is why this native intent is needed alongside it. */
export function buildNativeNavigationIntent(destination: string, avoid?: 'tolls' | 'highways'): string {
  const base = `google.navigation:q=${encodeURIComponent(destination)}`;
  return avoid ? `${base}&avoid=${avoid}` : base;
}

export function buildGoogleMapsDirectionsUrl(
  origin: string | null,
  destination: string,
  waypoints: string[],
  avoid: ('tolls' | 'highways')[] = [],
  startNavigation = false
): string {
  const params = new URLSearchParams({
    api: '1',
    destination,
    travelmode: 'driving',
  });
  // Omitting origin (e.g. for a "Current Location" origin) makes Google Maps fall back to the
  // device's real GPS location by itself — never substitute a GPS read of our own here, since
  // that would defeat the whole point of letting Google Maps decide when that's appropriate.
  if (origin) {
    params.set('origin', origin);
  }
  if (waypoints.length > 0) {
    params.set('waypoints', waypoints.join('|'));
  }
  if (avoid.length > 0) {
    params.set('avoid', avoid.join(','));
  }
  // dir_action=navigate asks the mobile Maps app to begin turn-by-turn immediately. Only ever set
  // together with an omitted origin (live GPS): with an explicit origin Google would navigate from
  // the device position instead, which is exactly the "entered origin dropped" bug.
  if (startNavigation) {
    params.set('dir_action', 'navigate');
  }
  return `https://www.google.com/maps/dir/?${params.toString()}`;
}

export interface ComparisonOutcomeVisual {
  icon: string;
  color: string;
  label: string;
  accessibilityLabel: string;
}

/** Visual treatment for each of the three possible comparison_outcome values. Falls back to the
 * neutral "no_lower_risk_found" treatment for an unknown/missing outcome (e.g. an older cached
 * response) — never guesses a more alarming or more reassuring state than we actually know. */
const COMPARISON_OUTCOME_VISUALS: Record<string, ComparisonOutcomeVisual> = {
  lower_risk_found: {
    icon: 'shield-checkmark',
    color: '#22c55e',
    label: 'Lower-exposure route found',
    accessibilityLabel: 'A route with lower calculated weather exposure was found.',
  },
  no_lower_risk_found: {
    icon: 'information-circle',
    color: '#a1a1aa',
    label: 'No lower-exposure route found',
    accessibilityLabel: 'No route with lower calculated weather exposure was found.',
  },
  insufficient_evidence: {
    icon: 'help-circle',
    color: '#eab308',
    label: 'Comparison uncertain',
    accessibilityLabel: 'There is not enough weather data to reliably compare these routes.',
  },
};

export function getComparisonOutcomeVisual(outcome: string | null | undefined): ComparisonOutcomeVisual {
  return COMPARISON_OUTCOME_VISUALS[outcome || ''] || COMPARISON_OUTCOME_VISUALS.no_lower_risk_found;
}

/** Every hazard this route is still exposed to that was actually factored into (or at least
 * considered for) the comparison — both precisely-measured polygon hazards and zone-only ones
 * whose exact extent couldn't be calculated. Deduplicated by alert id, excludes hazards whose
 * timing means they won't actually be active when the route reaches them. */
export function getAllRelevantAdvisories(risk: RouteWeatherRisk | null | undefined): HazardExposure[] {
  if (!risk?.hazard_exposures?.length) return [];
  const seen = new Set<string>();
  const result: HazardExposure[] = [];
  for (const h of risk.hazard_exposures) {
    if (!h.temporally_relevant) continue;
    if (seen.has(h.alert_id)) continue;
    seen.add(h.alert_id);
    result.push(h);
  }
  return result;
}

/** Just the advisories whose exact route exposure couldn't be calculated (no NWS polygon
 * available, e.g. a county-wide Flood Watch) — these must never be silently dropped just
 * because they can't contribute a precise number to the score. */
export function getZoneOnlyAdvisories(risk: RouteWeatherRisk | null | undefined): HazardExposure[] {
  return getAllRelevantAdvisories(risk).filter((h) => h.exposure_method === 'zone_only_uncertain');
}

/** Advisories confirmed to actually intersect this specific route's path ("On Your Route") —
 * distinct from getZoneOnlyAdvisories ("General Alerts in Your Area": real, active alerts for
 * the region that couldn't be confirmed against this exact road). Neither list is ever hidden
 * or merged silently into the other \u2014 a warning-zone overlap is never presented as a confirmed
 * on-road hazard. */
export function getOnRouteAdvisories(risk: RouteWeatherRisk | null | undefined): HazardExposure[] {
  return getAllRelevantAdvisories(risk).filter((h) => h.exposure_method === 'polygon_intersection');
}

export interface HazardMapPolygon {
  alertId: string;
  event: string;
  geometry: Record<string, any>;
}

/** Valid, confirmed-on-route hazard polygons for the map overlay \u2014 only ever from
 * getOnRouteAdvisories (zone-only/unconfirmed hazards never render a polygon on the map,
 * matching the same "never present a warning-zone overlap as confirmed" rule used
 * everywhere else). Deduplicated by alert_id defensively (the backend already dedupes
 * within one route, but the map must never render the same polygon twice even if that
 * ever changed). Missing/null/malformed geometry is skipped, never crashes the map. */
export function getRouteHazardPolygons(risk: RouteWeatherRisk | null | undefined): HazardMapPolygon[] {
  const seen = new Set<string>();
  const result: HazardMapPolygon[] = [];
  for (const h of getOnRouteAdvisories(risk)) {
    if (!h.geometry || typeof h.geometry !== 'object') continue;
    if (seen.has(h.alert_id)) continue;
    seen.add(h.alert_id);
    result.push({ alertId: h.alert_id, event: h.event, geometry: h.geometry });
  }
  return result;
}

/** One-line compact summary for a card's advisory count — names the single advisory directly
 * when there's only one (more useful than a bare "1 active advisory"), otherwise just the count,
 * with the full list available via the "View details" expansion. */
export function formatAdvisorySummary(advisories: HazardExposure[]): string {
  if (advisories.length === 0) return '';
  if (advisories.length === 1) return `1 active advisory: ${advisories[0].event}`;
  return `${advisories.length} active advisories`;
}

/** One line per advisory for the expanded "View details" list. */
export function formatAdvisoryDetailLine(advisory: HazardExposure): string {
  if (advisory.exposure_method === 'zone_only_uncertain') {
    return `${advisory.event} (area-wide — exact impact not precisely mapped)`;
  }
  if (advisory.exposure_miles > 0) {
    return `${advisory.event} (~${Math.round(advisory.exposure_miles)} mi along this route)`;
  }
  return advisory.event;
}

/** Never invent a reason the backend didn't give us — only fall back to a generic message when
 * uncertainty_reason itself is missing, which should not normally happen when uncertain=true. */
export function getUncertaintyDisplayText(risk: RouteWeatherRisk | null | undefined): string {
  return risk?.uncertainty_reason || 'Weather data incomplete for this route.';
}

/** A single, screen-reader-friendly sentence summarizing one route option card — used as the
 * card's accessibilityLabel so the same information conveyed visually (pill number, distance,
 * duration, risk level, badge) is available non-visually in one pass. */
export function buildCardAccessibilityLabel(option: RouteOption): string {
  const parts: string[] = [option.label];
  parts.push(`${Math.round(option.distanceMiles)} miles, about ${Math.round(option.durationMinutes)} minutes`);
  if (option.risk) {
    parts.push(`calculated weather-exposure risk level: ${option.risk.risk_level}`);
  }
  if (option.badge.kind === 'lower_risk') {
    parts.push(`lower weather exposure than the current route, ${option.badge.pointsBetter} points better`);
  } else if (option.badge.kind === 'restricted') {
    parts.push('restricted: bridge or height restriction, not suitable for this vehicle');
  } else if (option.badge.kind === 'uncertain') {
    parts.push(`weather data uncertain for this route: ${getUncertaintyDisplayText(option.risk)}`);
  }
  return parts.join('. ');
}

export { decodePolyline };

