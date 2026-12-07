import {
  buildRouteOptions,
  getComparisonStatusMessage,
  formatAddedDistance,
  formatAddedDuration,
  getRiskLevelColor,
  getRiskLabelText,
  getRiskLabelColor,
  pickIntermediateWaypoints,
  buildNavigationWaypoints,
  buildGoogleMapsDirectionsUrl,
  buildNativeNavigationIntent,
  getMapsAvoidParam,
  isCurrentLocationOrigin,
  getRecommendedOption,
  getRecommendationReason,
  getOtherOptions,
  getRouteLabel,
  formatComparisonSentence,
  getRouteExposureMiles,
  getOnRouteAdvisories,
  getRouteHazardPolygons,
  getNavigationButtonLabel,
  isSameRouteGeometry,
  MAX_SHAPING_WAYPOINTS,
  ROUTE_COLORS,
  getComparisonOutcomeVisual,
  getAllRelevantAdvisories,
  getZoneOnlyAdvisories,
  formatAdvisorySummary,
  formatAdvisoryDetailLine,
  getUncertaintyDisplayText,
  buildCardAccessibilityLabel,
  RouteWeatherResponseLike,
  WeatherRerouteAssessment,
  RouteWeatherRisk,
  HazardExposure,
  RouteOption,
} from '../app/utils/routeComparison';

function makeRisk(overrides: Partial<RouteWeatherRisk> = {}): RouteWeatherRisk {
  return {
    route_index: 0,
    distance_miles: 100,
    duration_minutes: 120,
    risk_score: 80,
    risk_level: 'low',
    hazard_count: 0,
    severe_weather: false,
    worst_road_condition: null,
    vehicle_restriction_checked: true,
    vehicle_restriction_blocked: false,
    uncertain: false,
    uncertainty_reason: null,
    eta_adjusted: false,
    forecast_horizon_limited: false,
    summary: '',
    ...overrides,
  };
}

function makeAssessment(overrides: Partial<WeatherRerouteAssessment> = {}): WeatherRerouteAssessment {
  return {
    schema_version: 1,
    routes: [],
    recommended_route_index: null,
    reroute_recommended: false,
    message: 'No safer alternate route found.',
    uncertain: false,
    ...overrides,
  };
}

const baseRoute: RouteWeatherResponseLike = {
  route_geometry: 'primary_geom',
  total_distance_miles: 174,
  total_duration_minutes: 180,
  route_alternatives: [
    { index: 1, route_geometry: 'alt1_geom', distance_miles: 182, duration_minutes: 195 },
    { index: 2, route_geometry: 'alt2_geom', distance_miles: 188, duration_minutes: 200 },
  ],
};

describe('buildRouteOptions', () => {
  it('includes the primary route plus up to three alternates, capped at 3', () => {
    const options = buildRouteOptions({
      ...baseRoute,
      route_alternatives: [
        ...baseRoute.route_alternatives!,
        { index: 3, route_geometry: 'alt3_geom', distance_miles: 300, duration_minutes: 300 },
        { index: 4, route_geometry: 'alt4_geom', distance_miles: 400, duration_minutes: 400 },
      ],
    });
    expect(options).toHaveLength(4); // primary + 3, fourth alternate dropped
    expect(options[0].index).toBe(0);
    expect(options[0].label).toBe('Current Route');
    expect(options[1].label).toBe('Route 2');
    expect(options[2].label).toBe('Route 3');
    expect(options[3].label).toBe('Route 4');
  });

  it('computes added distance/duration relative to the primary route', () => {
    const options = buildRouteOptions(baseRoute);
    expect(options[0].addedDistanceMiles).toBeNull();
    expect(options[1].addedDistanceMiles).toBeCloseTo(8);
    expect(options[1].addedDurationMinutes).toBeCloseTo(15);
  });

  it('returns only the primary route when there are no alternatives', () => {
    const options = buildRouteOptions({ route_geometry: 'g', total_distance_miles: 50, total_duration_minutes: 60 });
    expect(options).toHaveLength(1);
  });

  it('returns an empty list when route_geometry is missing entirely', () => {
    const options = buildRouteOptions({});
    expect(options).toHaveLength(0);
  });

  it('skips alternates with no geometry rather than rendering a broken card', () => {
    const options = buildRouteOptions({
      ...baseRoute,
      route_alternatives: [{ index: 1, route_geometry: '', distance_miles: 10, duration_minutes: 10 }],
    });
    expect(options).toHaveLength(1);
  });

  it('never throws and returns an empty list for completely malformed input', () => {
    expect(() => buildRouteOptions(null as any)).not.toThrow();
    expect(() => buildRouteOptions(undefined as any)).not.toThrow();
    expect(buildRouteOptions(null as any)).toEqual([]);
  });

  it('never throws when route_alternatives is not an array (malformed backend payload)', () => {
    const options = buildRouteOptions({ ...baseRoute, route_alternatives: 'not-an-array' as any });
    expect(options).toHaveLength(1); // primary only, malformed alternatives silently ignored
  });

  it('never throws when an alternative entry is null/malformed', () => {
    const options = buildRouteOptions({
      ...baseRoute,
      route_alternatives: [null as any, { index: 1, route_geometry: 'alt_geom', distance_miles: 5, duration_minutes: 5 }],
    });
    expect(options).toHaveLength(2); // primary + the one valid alternative
  });

  it('falls back non-numeric distance/duration fields to 0 instead of producing NaN', () => {
    const options = buildRouteOptions({
      route_geometry: 'g',
      total_distance_miles: 'not-a-number' as any,
      total_duration_minutes: undefined,
      route_alternatives: [{ index: 1, route_geometry: 'alt', distance_miles: NaN, duration_minutes: null as any }],
    });
    expect(Number.isNaN(options[0].distanceMiles)).toBe(false);
    expect(Number.isNaN(options[1].distanceMiles)).toBe(false);
    expect(Number.isNaN(options[1].addedDistanceMiles)).toBe(false);
  });

  it('attaches no risk/badge when weather_reroute is absent', () => {
    const options = buildRouteOptions(baseRoute);
    options.forEach((o) => {
      expect(o.risk).toBeNull();
      expect(o.badge).toEqual({ kind: 'none' });
    });
  });

  it('tags the primary route generationMethod as "primary" and alternates with their backend generation_method', () => {
    const options = buildRouteOptions({
      ...baseRoute,
      route_alternatives: [
        { index: 1, route_geometry: 'alt1_geom', distance_miles: 182, duration_minutes: 195, generation_method: 'exclude_toll' },
        { index: 2, route_geometry: 'alt2_geom', distance_miles: 188, duration_minutes: 200, generation_method: 'exclude_motorway' },
      ],
    });
    expect(options[0].generationMethod).toBe('primary');
    expect(options[1].generationMethod).toBe('exclude_toll');
    expect(options[2].generationMethod).toBe('exclude_motorway');
  });

  it('defaults an alternate\'s generationMethod to "mapbox_alternative" when the backend omits it', () => {
    const options = buildRouteOptions(baseRoute); // baseRoute alternates have no generation_method field
    expect(options[1].generationMethod).toBe('mapbox_alternative');
  });

  it('badges the backend-recommended alternate as lower_risk with the correct point delta', () => {
    const weather_reroute = makeAssessment({
      comparison_outcome: 'lower_risk_found',
      recommended_route_index: 1,
      reroute_recommended: true,
      message: 'Alternate route 1 reduces weather risk (+40 safety points).',
      routes: [
        makeRisk({ route_index: 0, risk_score: 40 }),
        makeRisk({ route_index: 1, risk_score: 80 }),
        makeRisk({ route_index: 2, risk_score: 60 }),
      ],
    });
    const options = buildRouteOptions({ ...baseRoute, weather_reroute });
    expect(options[0].badge).toEqual({ kind: 'none' }); // never badge the primary
    expect(options[1].badge).toEqual({ kind: 'lower_risk', pointsBetter: 40 });
    expect(options[2].badge).toEqual({ kind: 'none' }); // not recommended, not blocked/uncertain
  });

  it('never badges a route as lower_risk if recommended_route_index is set without the matching comparison_outcome (defensive consistency)', () => {
    const weather_reroute = makeAssessment({
      comparison_outcome: 'no_lower_risk_found', // inconsistent on purpose: index set, outcome says otherwise
      recommended_route_index: 1,
      routes: [
        makeRisk({ route_index: 0, risk_score: 40 }),
        makeRisk({ route_index: 1, risk_score: 80 }),
      ],
    });
    const options = buildRouteOptions({ ...baseRoute, route_alternatives: baseRoute.route_alternatives!.slice(0, 1), weather_reroute });
    expect(options[1].badge).toEqual({ kind: 'none' });
    // getRecommendedOption must agree: never recommend a route without a genuinely matching outcome.
    expect(getRecommendedOption(options, weather_reroute)?.index).toBe(0);
  });

  it('never badges a recommendation when the backend did not recommend one', () => {
    const weather_reroute = makeAssessment({
      recommended_route_index: null,
      reroute_recommended: false,
      routes: [makeRisk({ route_index: 0 }), makeRisk({ route_index: 1, risk_score: 95 }), makeRisk({ route_index: 2 })],
    });
    const options = buildRouteOptions({ ...baseRoute, weather_reroute });
    options.forEach((o) => expect(o.badge.kind).not.toBe('lower_risk'));
  });

  it('badges a blocked route as restricted even if its risk score looks good, and never as lower_risk', () => {
    const weather_reroute = makeAssessment({
      recommended_route_index: null,
      routes: [
        makeRisk({ route_index: 0, risk_score: 40 }),
        makeRisk({ route_index: 1, risk_score: 95, vehicle_restriction_blocked: true }),
      ],
    });
    const options = buildRouteOptions({ ...baseRoute, route_alternatives: baseRoute.route_alternatives!.slice(0, 1), weather_reroute });
    expect(options[1].badge).toEqual({ kind: 'restricted' });
  });

  it('badges an uncertain route as uncertain, never claiming it is safer', () => {
    const weather_reroute = makeAssessment({
      recommended_route_index: null,
      uncertain: true,
      routes: [
        makeRisk({ route_index: 0, risk_score: 40 }),
        makeRisk({ route_index: 1, risk_score: 95, uncertain: true, uncertainty_reason: 'incomplete data' }),
      ],
    });
    const options = buildRouteOptions({ ...baseRoute, route_alternatives: baseRoute.route_alternatives!.slice(0, 1), weather_reroute });
    expect(options[1].badge).toEqual({ kind: 'uncertain' });
  });
});

describe('ROUTE_COLORS', () => {
  it('provides exactly 4 distinct colors to cover primary + up to 3 alternates', () => {
    expect(ROUTE_COLORS).toHaveLength(4);
    expect(new Set(ROUTE_COLORS).size).toBe(4);
    ROUTE_COLORS.forEach((c) => expect(c).toMatch(/^#[0-9a-f]{6}$/i));
  });
});

describe('getComparisonStatusMessage', () => {
  it('returns the explicit unavailable message when weather_reroute is null (SMART_REROUTE_ENABLED=0)', () => {
    expect(getComparisonStatusMessage(null)).toBe('Weather-risk comparison unavailable.');
  });

  it('returns the explicit unavailable message when weather_reroute is undefined', () => {
    expect(getComparisonStatusMessage(undefined)).toBe('Weather-risk comparison unavailable.');
  });

  it('passes through the backend "no safer alternate" message verbatim', () => {
    const assessment = makeAssessment({ message: 'No safer alternate route found.' });
    expect(getComparisonStatusMessage(assessment)).toBe('No safer alternate route found.');
  });

  it('passes through the backend recommendation message verbatim', () => {
    const assessment = makeAssessment({ message: 'Alternate route 1 reduces weather risk (+40 safety points).' });
    expect(getComparisonStatusMessage(assessment)).toBe('Alternate route 1 reduces weather risk (+40 safety points).');
  });
});

describe('formatAddedDistance / formatAddedDuration', () => {
  it('labels the primary route distinctly from a numeric delta', () => {
    expect(formatAddedDistance(null)).toBe('Current route');
  });

  it('formats a positive delta with a plus sign', () => {
    expect(formatAddedDistance(8)).toBe('+8 mi');
    expect(formatAddedDuration(15)).toBe('+15 min');
  });

  it('formats a negative delta with a minus sign (a shorter alternate)', () => {
    expect(formatAddedDistance(-5)).toBe('-5 mi');
  });

  it('treats near-zero deltas as "same"', () => {
    expect(formatAddedDistance(0.2)).toBe('Same distance');
    expect(formatAddedDuration(0.5)).toBe('Same time');
  });
});

describe('getRiskLevelColor', () => {
  it.each([
    ['low', '#22c55e'],
    ['moderate', '#eab308'],
    ['high', '#f97316'],
    ['extreme', '#ef4444'],
    [null, '#6b7280'],
    ['unknown-level', '#6b7280'],
  ])('maps %s to %s', (level, color) => {
    expect(getRiskLevelColor(level as any)).toBe(color);
  });
});

describe('getRiskLabelText / getRiskLabelColor', () => {
  it('shows the risk level and hazard count for a fully-evaluated route', () => {
    const risk = makeRisk({ risk_level: 'low', hazard_count: 3, uncertain: false });
    expect(getRiskLabelText(risk)).toBe('Risk: Low · 3 hazards');
    expect(getRiskLabelColor(risk)).toBe('#22c55e');
  });

  it('omits the hazard count when there are none', () => {
    const risk = makeRisk({ risk_level: 'low', hazard_count: 0, uncertain: false });
    expect(getRiskLabelText(risk)).toBe('Risk: Low');
  });

  it('never shows "Extreme" for a timed-out/failed evaluation, regardless of the backend risk_level value', () => {
    const risk = makeRisk({ risk_level: 'extreme', hazard_count: 0, uncertain: true, uncertainty_reason: 'Weather evaluation for this route timed out.' });
    expect(getRiskLabelText(risk)).toBe('Risk: Unknown — evaluation unavailable');
    expect(getRiskLabelText(risk)).not.toContain('Extreme');
  });

  it('uses the neutral gray color for an uncertain route, never the alarming red', () => {
    const risk = makeRisk({ risk_level: 'extreme', uncertain: true });
    expect(getRiskLabelColor(risk)).toBe('#6b7280');
  });

  it('also treats the new "unknown" sentinel risk_level correctly when not uncertain-flagged (defensive)', () => {
    const risk = makeRisk({ risk_level: 'unknown', uncertain: false, hazard_count: 0 });
    expect(getRiskLabelText(risk)).toBe('Risk: Unknown');
    expect(getRiskLabelColor(risk)).toBe('#6b7280');
  });
});

describe('pickIntermediateWaypoints', () => {
  it('returns no waypoints for a 2-point (origin/destination only) route', () => {
    expect(pickIntermediateWaypoints([[0, 0], [1, 1]])).toEqual([]);
  });

  it('returns all interior points when there are fewer than the max', () => {
    const coords: [number, number][] = [[0, 0], [1, 1], [2, 2], [3, 3]];
    expect(pickIntermediateWaypoints(coords, 3)).toEqual([[1, 1], [2, 2]]);
  });

  it('never returns more than the configured max, even for a very long route', () => {
    const coords: [number, number][] = Array.from({ length: 500 }, (_, i) => [i, i] as [number, number]);
    const picked = pickIntermediateWaypoints(coords);
    expect(picked.length).toBeLessThanOrEqual(MAX_SHAPING_WAYPOINTS);
  });

  it('spreads picked points across the route rather than clustering near the start', () => {
    const coords: [number, number][] = Array.from({ length: 100 }, (_, i) => [i, i] as [number, number]);
    const picked = pickIntermediateWaypoints(coords, 3);
    const lats = picked.map((p) => p[0]);
    expect(Math.max(...lats)).toBeGreaterThan(60);
  });
});

describe('buildNavigationWaypoints', () => {
  const longCoords: [number, number][] = Array.from({ length: 100 }, (_, i) => [i, i] as [number, number]);

  it('includes every required stop, never dropping or reordering them', () => {
    const result = buildNavigationWaypoints(['Stop A', 'Stop B'], longCoords);
    expect(result[0]).toBe('Stop A');
    expect(result[1]).toBe('Stop B');
  });

  it('fills only the remaining budget with shaping points after required stops', () => {
    const result = buildNavigationWaypoints(['Stop A'], longCoords, 3);
    expect(result).toHaveLength(3); // 1 required stop + 2 shaping points (budget 3 - 1)
    expect(result[0]).toBe('Stop A');
  });

  it('adds zero shaping points when required stops already meet or exceed the budget', () => {
    const result = buildNavigationWaypoints(['Stop A', 'Stop B', 'Stop C', 'Stop D'], longCoords, 3);
    expect(result).toEqual(['Stop A', 'Stop B', 'Stop C', 'Stop D']); // all 4 stops preserved, no shaping added
  });

  it('filters out blank/empty stop entries without affecting valid ones', () => {
    const result = buildNavigationWaypoints(['', '  ', 'Stop A'], longCoords, 3);
    expect(result).toContain('Stop A');
    expect(result.filter((w) => w === '')).toHaveLength(0);
  });

  it('adds only shaping points when there are no required stops', () => {
    const result = buildNavigationWaypoints([], longCoords, 3);
    expect(result).toHaveLength(3);
  });
});

describe('buildGoogleMapsDirectionsUrl', () => {
  it('builds a valid Directions URL with no waypoints', () => {
    const url = buildGoogleMapsDirectionsUrl('Seattle, WA', 'Portland, OR', []);
    expect(url).toContain('https://www.google.com/maps/dir/?');
    expect(url).toContain('origin=Seattle%2C+WA');
    expect(url).toContain('destination=Portland%2C+OR');
    expect(url).not.toContain('waypoints=');
  });

  it('includes a pipe-separated waypoints param when points are provided', () => {
    const url = buildGoogleMapsDirectionsUrl('A', 'B', ['1.5,2.5', '3.5,4.5']);
    expect(url).toContain('waypoints=1.5%2C2.5%7C3.5%2C4.5');
  });

  it('preserves a required stop address alongside lat,lng shaping points, in order', () => {
    const url = buildGoogleMapsDirectionsUrl('A', 'B', ['123 Main St, Springfield', '1.5,2.5']);
    expect(url).toContain('waypoints=123+Main+St%2C+Springfield%7C1.5%2C2.5');
  });

  it('includes an explicit origin for a remote-origin trip rather than omitting it (the exact Marengo -> Cedar Rapids navigation handoff bug)', () => {
    const url = buildGoogleMapsDirectionsUrl('Marengo, Iowa', 'Cedar Rapids, Iowa', []);
    expect(url).toContain('origin=Marengo%2C+Iowa');
    expect(url).toContain('destination=Cedar+Rapids%2C+Iowa');
  });

  it('omits the origin param entirely when origin is null, letting Google Maps fall back to real GPS (the only case that should ever do so)', () => {
    const url = buildGoogleMapsDirectionsUrl(null, 'Key West, FL', []);
    expect(url).not.toContain('origin=');
    expect(url).toContain('destination=Key+West%2C+FL');
  });

  it('adds a comma-separated avoid param alongside an explicit origin, without ever substituting a destination-only intent', () => {
    const url = buildGoogleMapsDirectionsUrl('Tampa, FL', 'Key West, FL', [], ['tolls']);
    expect(url).toContain('origin=Tampa%2C+FL');
    expect(url).toContain('destination=Key+West%2C+FL');
    expect(url).toContain('avoid=tolls');
  });

  it('properly encodes addresses with spaces/commas and raw lat,lng coordinate waypoints', () => {
    const url = buildGoogleMapsDirectionsUrl('123 Main St, Springfield, IL', '456 Oak Ave, Peoria, IL', ['40.123456,-89.654321']);
    expect(url).toContain('origin=123+Main+St%2C+Springfield%2C+IL');
    expect(url).toContain('destination=456+Oak+Ave%2C+Peoria%2C+IL');
    expect(url).toContain('waypoints=40.123456%2C-89.654321');
  });
});

describe('isCurrentLocationOrigin', () => {
  it('recognizes the "Current Location" and "My Location" sentinels, case/whitespace-insensitively', () => {
    expect(isCurrentLocationOrigin('Current Location')).toBe(true);
    expect(isCurrentLocationOrigin('  current location  ')).toBe(true);
    expect(isCurrentLocationOrigin('MY LOCATION')).toBe(true);
  });

  it('never treats a real entered address as the current-location sentinel', () => {
    expect(isCurrentLocationOrigin('Marengo, Iowa')).toBe(false);
    expect(isCurrentLocationOrigin('Tampa, FL')).toBe(false);
    expect(isCurrentLocationOrigin('')).toBe(false);
    expect(isCurrentLocationOrigin(null)).toBe(false);
    expect(isCurrentLocationOrigin(undefined)).toBe(false);
  });
});

describe('buildNativeNavigationIntent', () => {
  it('builds a destination-only native intent with no avoid param', () => {
    expect(buildNativeNavigationIntent('Cedar Rapids, Iowa')).toBe('google.navigation:q=Cedar%20Rapids%2C%20Iowa');
  });

  it('appends an avoid param when provided', () => {
    expect(buildNativeNavigationIntent('Cedar Rapids, Iowa', 'tolls')).toBe('google.navigation:q=Cedar%20Rapids%2C%20Iowa&avoid=tolls');
    expect(buildNativeNavigationIntent('Cedar Rapids, Iowa', 'highways')).toBe('google.navigation:q=Cedar%20Rapids%2C%20Iowa&avoid=highways');
  });

  it('properly encodes spaces and commas in the destination', () => {
    expect(buildNativeNavigationIntent('456 Oak Ave, Peoria, IL')).toBe('google.navigation:q=456%20Oak%20Ave%2C%20Peoria%2C%20IL');
  });
});

describe('getMapsAvoidParam', () => {
  it('maps exclude_toll to the native "tolls" avoid parameter', () => {
    expect(getMapsAvoidParam('exclude_toll')).toBe('tolls');
  });

  it('maps exclude_motorway to the native "highways" avoid parameter', () => {
    expect(getMapsAvoidParam('exclude_motorway')).toBe('highways');
  });

  it('returns null for a generic mapbox_alternative (no native avoid-preference equivalent)', () => {
    expect(getMapsAvoidParam('mapbox_alternative')).toBeNull();
  });

  it('returns null for the primary route and any unrecognized method', () => {
    expect(getMapsAvoidParam('primary')).toBeNull();
    expect(getMapsAvoidParam('something_new')).toBeNull();
  });
});

describe('getRecommendedOption', () => {
  it('returns the backend-confirmed safer alternative when comparison_outcome is lower_risk_found', () => {
    const options = buildRouteOptions(baseRoute);
    const weatherReroute = makeAssessment({ comparison_outcome: 'lower_risk_found', recommended_route_index: 1 });
    const recommended = getRecommendedOption(options, weatherReroute);
    expect(recommended?.index).toBe(1);
  });

  it('falls back to the primary route when no safer alternative was found', () => {
    const options = buildRouteOptions(baseRoute);
    const weatherReroute = makeAssessment({ comparison_outcome: 'no_lower_risk_found', recommended_route_index: null });
    const recommended = getRecommendedOption(options, weatherReroute);
    expect(recommended?.index).toBe(0);
  });

  it('falls back to the primary route when weather_reroute is entirely absent (flag off)', () => {
    const options = buildRouteOptions(baseRoute);
    expect(getRecommendedOption(options, null)?.index).toBe(0);
  });

  it('never recommends a route the backend did not confirm, even if comparison_outcome is missing/unknown', () => {
    const options = buildRouteOptions(baseRoute);
    const weatherReroute = makeAssessment({ comparison_outcome: undefined, recommended_route_index: 1 });
    expect(getRecommendedOption(options, weatherReroute)?.index).toBe(0);
  });

  it('returns null when there are no options at all', () => {
    expect(getRecommendedOption([], null)).toBeNull();
  });

  // --- Eligibility-based fallback (never blindly assume the original route is best) ---

  it('recommends a fully-evaluated, eligible, faster alternate instead of blindly defaulting to an uncertain primary route', () => {
    const weatherReroute = makeAssessment({
      comparison_outcome: 'no_lower_risk_found',
      recommended_route_index: null,
      routes: [
        makeRisk({ route_index: 0, uncertain: true, uncertainty_reason: 'coverage gap' }),
        makeRisk({ route_index: 1, uncertain: false, risk_score: 70 }),
      ],
    });
    const options = buildRouteOptions({ ...baseRoute, route_alternatives: baseRoute.route_alternatives!.slice(0, 1), weather_reroute: weatherReroute });
    // alt1 (index 1) is fully evaluated and eligible; primary (index 0) is uncertain.
    expect(getRecommendedOption(options, weatherReroute)?.index).toBe(1);
  });

  it('picks the quickest among multiple eligible alternates when the primary itself is ineligible', () => {
    const weatherReroute = makeAssessment({
      comparison_outcome: 'no_lower_risk_found',
      routes: [
        makeRisk({ route_index: 0, vehicle_restriction_blocked: true }),
        makeRisk({ route_index: 1, risk_score: 70 }),
        makeRisk({ route_index: 2, risk_score: 65 }),
      ],
    });
    const options = buildRouteOptions({ ...baseRoute, weather_reroute: weatherReroute }); // alt1: 195min, alt2: 200min
    expect(getRecommendedOption(options, weatherReroute)?.index).toBe(1); // alt1 is quicker than alt2
  });

  it('falls back to the primary route when every option is ineligible (nothing to safely recommend instead)', () => {
    const weatherReroute = makeAssessment({
      comparison_outcome: 'no_lower_risk_found',
      routes: [
        makeRisk({ route_index: 0, uncertain: true }),
        makeRisk({ route_index: 1, uncertain: true }),
      ],
    });
    const options = buildRouteOptions({ ...baseRoute, route_alternatives: baseRoute.route_alternatives!.slice(0, 1), weather_reroute: weatherReroute });
    expect(getRecommendedOption(options, weatherReroute)?.index).toBe(0);
  });

  it('never applies eligibility-based reasoning when there is no weather_reroute at all, regardless of any stray risk data', () => {
    const options = buildRouteOptions(baseRoute);
    expect(getRecommendedOption(options, null)?.index).toBe(0);
    expect(getRecommendedOption(options, undefined)?.index).toBe(0);
  });

  it('treats a route whose vehicle-restriction status was never checked as ineligible, same as a confirmed block', () => {
    const weatherReroute = makeAssessment({
      comparison_outcome: 'no_lower_risk_found',
      routes: [
        makeRisk({ route_index: 0, vehicle_restriction_checked: false }),
        makeRisk({ route_index: 1, vehicle_restriction_checked: true, vehicle_restriction_blocked: false, risk_score: 70 }),
      ],
    });
    const options = buildRouteOptions({ ...baseRoute, route_alternatives: baseRoute.route_alternatives!.slice(0, 1), weather_reroute: weatherReroute });
    expect(getRecommendedOption(options, weatherReroute)?.index).toBe(1);
  });
});

describe('getRecommendationReason', () => {
  it('explains a confirmed lower weather-exposure recommendation', () => {
    const options = buildRouteOptions(baseRoute);
    const weatherReroute = makeAssessment({ comparison_outcome: 'lower_risk_found', recommended_route_index: 1 });
    const recommended = getRecommendedOption(options, weatherReroute);
    expect(getRecommendationReason(recommended, weatherReroute, true)).toBe(
      'This route has the lowest assessed weather exposure among the routes evaluated.'
    );
  });

  it('explains a "quickest practical eligible route" recommendation honestly, never claiming a safety win', () => {
    const options = buildRouteOptions(baseRoute);
    const weatherReroute = makeAssessment({ comparison_outcome: 'no_lower_risk_found', recommended_route_index: null });
    const recommended = getRecommendedOption(options, weatherReroute);
    const reason = getRecommendationReason(recommended, weatherReroute, true);
    expect(reason).toBe('No alternate route showed a confirmed weather-risk improvement, so this is the quickest practical eligible route for this trip.');
    expect(reason).not.toMatch(/lowest|safer|safest/i);
  });

  it('says this is the only available route when there are no alternatives at all', () => {
    const options = buildRouteOptions({ route_geometry: 'g', total_distance_miles: 50, total_duration_minutes: 60 });
    const recommended = getRecommendedOption(options, null);
    expect(getRecommendationReason(recommended, null, false)).toBe('This is the only available route for this trip.');
  });

  it('is honest about an unavailable weather comparison, never implying a route was vetted', () => {
    const options = buildRouteOptions(baseRoute);
    const recommended = getRecommendedOption(options, null);
    expect(getRecommendationReason(recommended, null, true)).toBe(
      'Weather-risk comparison is unavailable for this trip; showing the available route.'
    );
  });

  it('never dresses up an uncertain/unevaluated recommended route as confirmed safer', () => {
    const weatherReroute = makeAssessment({
      comparison_outcome: 'insufficient_evidence',
      routes: [makeRisk({ route_index: 0, uncertain: true, uncertainty_reason: 'timed out' })],
    });
    const options = buildRouteOptions({ route_geometry: 'g', total_distance_miles: 50, total_duration_minutes: 60, weather_reroute: weatherReroute });
    const recommended = getRecommendedOption(options, weatherReroute);
    const reason = getRecommendationReason(recommended, weatherReroute, false);
    expect(reason).toBe('Weather evaluation for this route could not be fully completed, so it is not confirmed safer — showing the most practical available route.');
    expect(reason).not.toMatch(/lowest|safest/i);
  });

  it('returns an empty string when there is no recommendation to explain', () => {
    expect(getRecommendationReason(null, null, false)).toBe('');
  });
});

describe('getOtherOptions', () => {
  it('excludes only the recommended option, keeping every other one', () => {
    const options = buildRouteOptions(baseRoute);
    const recommended = options[0];
    const others = getOtherOptions(options, recommended);
    expect(others).toHaveLength(2);
    expect(others.find((o) => o.index === recommended.index)).toBeUndefined();
  });

  it('returns every option unchanged when there is no recommended option', () => {
    const options = buildRouteOptions(baseRoute);
    expect(getOtherOptions(options, null)).toEqual(options);
  });
});

function makeIndexedOption(index: number, overrides: Partial<RouteOption> = {}): RouteOption {
  return {
    index,
    label: `Route ${index + 1}`,
    routeGeometry: 'g',
    distanceMiles: 100,
    durationMinutes: 120,
    addedDistanceMiles: index === 0 ? null : 0,
    addedDurationMinutes: index === 0 ? null : 0,
    risk: null,
    badge: { kind: 'none' },
    generationMethod: index === 0 ? 'primary' : 'mapbox_alternative',
    ...overrides,
  };
}

describe('getRouteLabel', () => {
  it('labels the primary route "Current Route" when it is the recommendation (no safer alternative found)', () => {
    const options = buildRouteOptions(baseRoute);
    const recommended = options[0];
    expect(getRouteLabel(recommended, options, recommended)).toBe('Current Route');
  });

  it('labels a backend-confirmed safer alternative "Safest Route", never for an unconfirmed one', () => {
    const options = buildRouteOptions(baseRoute);
    const recommended = options[1];
    expect(getRouteLabel(recommended, options, recommended)).toBe('Safest Route');
  });

  it('never labels an alternate "Fastest Route" when the current/recommended route is actually quicker (the reported bug)', () => {
    // Current route: 4h10m/300mi, genuinely the fastest AND shortest of everything shown.
    // The old buggy logic excluded the current route from the "fastest" comparison pool
    // entirely, so the quickest ALTERNATE (4h39m) would still win "Fastest Route" despite
    // being slower than the current route — this must never happen.
    const current = makeIndexedOption(0, { distanceMiles: 300, durationMinutes: 250 });
    const alt1 = makeIndexedOption(1, { distanceMiles: 310, durationMinutes: 279 });
    const alt2 = makeIndexedOption(2, { distanceMiles: 320, durationMinutes: 290 });
    const alt3 = makeIndexedOption(3, { distanceMiles: 305, durationMinutes: 285 });
    const options = [current, alt1, alt2, alt3];
    const recommended = current; // no safer alternative found
    expect(getRouteLabel(alt1, options, recommended)).not.toBe('Fastest Route');
    expect(getRouteLabel(alt2, options, recommended)).not.toBe('Fastest Route');
    expect(getRouteLabel(alt3, options, recommended)).not.toBe('Fastest Route');
  });

  it('labels the globally fastest alternate "Fastest Route" when it truly is faster than the current/recommended route', () => {
    const current = makeIndexedOption(0, { distanceMiles: 200, durationMinutes: 300 });
    const safest = makeIndexedOption(1, { distanceMiles: 210, durationMinutes: 320 }); // backend-recommended
    const trueFastest = makeIndexedOption(2, { distanceMiles: 205, durationMinutes: 290 }); // faster than current
    const other = makeIndexedOption(3, { distanceMiles: 220, durationMinutes: 310 });
    const options = [current, safest, trueFastest, other];
    const recommended = safest;
    expect(getRouteLabel(trueFastest, options, recommended)).toBe('Fastest Route');
  });

  it('labels the globally shortest alternate "Shortest Route" when it is not also the fastest', () => {
    const current = makeIndexedOption(0, { distanceMiles: 200, durationMinutes: 300 });
    const safest = makeIndexedOption(1, { distanceMiles: 210, durationMinutes: 320 });
    const fastest = makeIndexedOption(2, { distanceMiles: 205, durationMinutes: 290 });
    const shortest = makeIndexedOption(3, { distanceMiles: 190, durationMinutes: 305 }); // shorter than current, not fastest
    const options = [current, safest, fastest, shortest];
    const recommended = safest;
    expect(getRouteLabel(shortest, options, recommended)).toBe('Shortest Route');
  });

  it('labels the alternate with the lowest real weather exposure "Lowest Weather Exposure Route" when it wins no other metric', () => {
    const makeHazard = (miles: number) => ({
      alert_id: 'a', event: 'Flood Watch', severity: 'Moderate', exposure_miles: miles, exposure_minutes: 5,
      exposure_method: 'polygon_intersection' as const, entry_mile: 1, temporally_relevant: true, shared_with_all_routes: false, weight: 1,
    });
    // current/safest both carry SOME exposure too, so the "lowest exposure" superlative is
    // judged across every option \u2014 not just the leftover alternates \u2014 same principle as fastest/shortest.
    const current = makeIndexedOption(0, { distanceMiles: 200, durationMinutes: 300, risk: makeRisk({ hazard_exposures: [makeHazard(5)] }) });
    const safest = makeIndexedOption(1, { distanceMiles: 210, durationMinutes: 320, risk: makeRisk({ hazard_exposures: [makeHazard(6)] }) });
    const lowExposure = makeIndexedOption(2, { distanceMiles: 215, durationMinutes: 325, risk: makeRisk({ hazard_exposures: [makeHazard(1)] }) });
    const highExposure = makeIndexedOption(3, { distanceMiles: 218, durationMinutes: 330, risk: makeRisk({ hazard_exposures: [makeHazard(8)] }) });
    const options = [current, safest, lowExposure, highExposure];
    const recommended = safest;
    expect(getRouteLabel(lowExposure, options, recommended)).toBe('Lowest Weather Exposure Route');
  });

  it('labels a restricted (bridge/height) alternative "Restricted Route"', () => {
    const weatherReroute = makeAssessment({
      routes: [
        makeRisk({ route_index: 0, risk_score: 40 }),
        makeRisk({ route_index: 1, risk_score: 95, vehicle_restriction_blocked: true }),
      ],
    });
    const options = buildRouteOptions({ ...baseRoute, route_alternatives: baseRoute.route_alternatives!.slice(0, 1), weather_reroute: weatherReroute });
    const recommended = options[0];
    expect(getRouteLabel(options[1], options, recommended)).toBe('Restricted Route');
  });

  it('labels a timed-out/uncertain alternative "Uncertain Route"', () => {
    const weatherReroute = makeAssessment({
      routes: [
        makeRisk({ route_index: 0, risk_score: 40 }),
        makeRisk({ route_index: 1, risk_score: 0, risk_level: 'unknown', uncertain: true, uncertainty_reason: 'timed out' }),
      ],
    });
    const options = buildRouteOptions({ ...baseRoute, route_alternatives: baseRoute.route_alternatives!.slice(0, 1), weather_reroute: weatherReroute });
    const recommended = options[0];
    expect(getRouteLabel(options[1], options, recommended)).toBe('Uncertain Route');
  });

  it('falls back to a numbered "Alternative Route N" label (by actual position) for anything that wins no measured tradeoff, never "Balanced Route"', () => {
    const options = buildRouteOptions(baseRoute); // current is fastest+shortest; alt1/alt2 win nothing
    const recommended = options[0];
    expect(getRouteLabel(options[1], options, recommended)).toBe('Alternative Route 2');
    expect(getRouteLabel(options[2], options, recommended)).toBe('Alternative Route 3');
  });

  it('never assigns the same label to two different routes, even when several tie on every metric', () => {
    const current = makeIndexedOption(0, { distanceMiles: 300, durationMinutes: 250 });
    const alt1 = makeIndexedOption(1, { distanceMiles: 310, durationMinutes: 279 });
    const alt2 = makeIndexedOption(2, { distanceMiles: 320, durationMinutes: 290 });
    const alt3 = makeIndexedOption(3, { distanceMiles: 305, durationMinutes: 285 });
    const options = [current, alt1, alt2, alt3];
    const recommended = current;
    const labels = options.map((o) => getRouteLabel(o, options, recommended));
    expect(new Set(labels).size).toBe(labels.length);
    expect(labels).toEqual(['Current Route', 'Alternative Route 2', 'Alternative Route 3', 'Alternative Route 4']);
  });
});

describe('formatComparisonSentence', () => {
  it('describes a slower, farther alternate in plain English', () => {
    const recommended: RouteOption = { index: 0, label: 'Current Route', routeGeometry: 'g', distanceMiles: 100, durationMinutes: 120, addedDistanceMiles: null, addedDurationMinutes: null, risk: null, badge: { kind: 'none' }, generationMethod: 'primary' };
    const option: RouteOption = { ...recommended, index: 1, distanceMiles: 114, durationMinutes: 148 };
    expect(formatComparisonSentence(option, recommended)).toBe('28 minutes longer and 14 miles farther');
  });

  it('describes a faster, shorter alternate correctly', () => {
    const recommended: RouteOption = { index: 0, label: '', routeGeometry: 'g', distanceMiles: 100, durationMinutes: 120, addedDistanceMiles: null, addedDurationMinutes: null, risk: null, badge: { kind: 'none' }, generationMethod: 'primary' };
    const option: RouteOption = { ...recommended, index: 1, distanceMiles: 90, durationMinutes: 100 };
    expect(formatComparisonSentence(option, recommended)).toBe('20 minutes shorter and 10 miles shorter');
  });

  it('returns an empty string when comparing the recommended option to itself', () => {
    const recommended: RouteOption = { index: 0, label: '', routeGeometry: 'g', distanceMiles: 100, durationMinutes: 120, addedDistanceMiles: null, addedDurationMinutes: null, risk: null, badge: { kind: 'none' }, generationMethod: 'primary' };
    expect(formatComparisonSentence(recommended, recommended)).toBe('');
  });
});

describe('getRouteExposureMiles', () => {
  it('sums exposure_miles across every relevant hazard', () => {
    const risk = makeRisk({
      hazard_exposures: [
        { alert_id: 'a', event: 'Flood Warning', severity: 'Severe', exposure_miles: 12.3, exposure_minutes: 10, exposure_method: 'polygon_intersection', entry_mile: 1, temporally_relevant: true, shared_with_all_routes: false, weight: 1 },
        { alert_id: 'b', event: 'Flood Watch', severity: 'Moderate', exposure_miles: 0, exposure_minutes: 0, exposure_method: 'zone_only_uncertain', entry_mile: null, temporally_relevant: true, shared_with_all_routes: false, weight: 1 },
      ],
    });
    expect(getRouteExposureMiles(risk)).toBeCloseTo(12.3);
  });

  it('returns 0 when there is no risk data at all', () => {
    expect(getRouteExposureMiles(null)).toBe(0);
  });
});

describe('getOnRouteAdvisories', () => {
  it('includes only polygon_intersection hazards, excluding zone-only ones', () => {
    const risk = makeRisk({
      hazard_exposures: [
        { alert_id: 'a', event: 'Flood Warning', severity: 'Severe', exposure_miles: 5, exposure_minutes: 10, exposure_method: 'polygon_intersection', entry_mile: 1, temporally_relevant: true, shared_with_all_routes: false, weight: 1 },
        { alert_id: 'b', event: 'Flood Watch', severity: 'Moderate', exposure_miles: 0, exposure_minutes: 0, exposure_method: 'zone_only_uncertain', entry_mile: null, temporally_relevant: true, shared_with_all_routes: false, weight: 1 },
      ],
    });
    const onRoute = getOnRouteAdvisories(risk);
    expect(onRoute).toHaveLength(1);
    expect(onRoute[0].alert_id).toBe('a');
  });
});

describe('getRouteHazardPolygons', () => {
  const poly = { type: 'Polygon', coordinates: [[[-80, 30], [-80, 31], [-79, 31], [-79, 30], [-80, 30]]] };

  it('includes only confirmed-on-route hazards that carry valid geometry', () => {
    const risk = makeRisk({
      hazard_exposures: [
        { alert_id: 'a', event: 'Flood Warning', severity: 'Severe', exposure_miles: 5, exposure_minutes: 10, exposure_method: 'polygon_intersection', entry_mile: 1, temporally_relevant: true, shared_with_all_routes: false, weight: 1, geometry: poly },
        { alert_id: 'b', event: 'Flood Watch', severity: 'Moderate', exposure_miles: 0, exposure_minutes: 0, exposure_method: 'zone_only_uncertain', entry_mile: null, temporally_relevant: true, shared_with_all_routes: false, weight: 1, geometry: null },
      ],
    });
    const polygons = getRouteHazardPolygons(risk);
    expect(polygons).toHaveLength(1);
    expect(polygons[0].alertId).toBe('a');
    expect(polygons[0].geometry).toEqual(poly);
  });

  it('skips a polygon_intersection hazard whose geometry is missing (older backend / failed validation)', () => {
    const risk = makeRisk({
      hazard_exposures: [
        { alert_id: 'a', event: 'Flood Warning', severity: 'Severe', exposure_miles: 5, exposure_minutes: 10, exposure_method: 'polygon_intersection', entry_mile: 1, temporally_relevant: true, shared_with_all_routes: false, weight: 1 },
      ],
    });
    expect(getRouteHazardPolygons(risk)).toHaveLength(0);
  });

  it('never includes a zone-only hazard even if it somehow carries a geometry value', () => {
    const risk = makeRisk({
      hazard_exposures: [
        { alert_id: 'a', event: 'Flood Watch', severity: 'Moderate', exposure_miles: 0, exposure_minutes: 0, exposure_method: 'zone_only_uncertain', entry_mile: null, temporally_relevant: true, shared_with_all_routes: false, weight: 1, geometry: poly },
      ],
    });
    expect(getRouteHazardPolygons(risk)).toHaveLength(0);
  });

  it('dedupes by alert_id defensively, even if the same alert somehow appears twice', () => {
    const risk = makeRisk({
      hazard_exposures: [
        { alert_id: 'dup', event: 'Flood Warning', severity: 'Severe', exposure_miles: 5, exposure_minutes: 10, exposure_method: 'polygon_intersection', entry_mile: 1, temporally_relevant: true, shared_with_all_routes: false, weight: 1, geometry: poly },
        { alert_id: 'dup', event: 'Flood Warning', severity: 'Severe', exposure_miles: 5, exposure_minutes: 10, exposure_method: 'polygon_intersection', entry_mile: 1, temporally_relevant: true, shared_with_all_routes: false, weight: 1, geometry: poly },
      ],
    });
    expect(getRouteHazardPolygons(risk)).toHaveLength(1);
  });

  it('returns an empty list when there is no risk data at all', () => {
    expect(getRouteHazardPolygons(null)).toEqual([]);
  });
});

describe('getNavigationButtonLabel', () => {
  it('reads "Navigate Recommended Route" when the selected option is the recommendation', () => {
    const options = buildRouteOptions(baseRoute);
    const recommended = options[0];
    expect(getNavigationButtonLabel(options[0], options, recommended)).toBe('Navigate Recommended Route');
  });

  it('reads "Navigate Selected Route" the moment the driver picks anything else', () => {
    const options = buildRouteOptions(baseRoute);
    const recommended = options[0];
    expect(getNavigationButtonLabel(options[1], options, recommended)).toBe('Navigate Selected Route');
  });

  it('reads "Navigate Selected Route" when there is no recommendation at all', () => {
    const options = buildRouteOptions(baseRoute);
    expect(getNavigationButtonLabel(options[0], options, null)).toBe('Navigate Selected Route');
  });
});

// Minimal precision-6 polyline encoder for building realistic test fixtures (inverse of
// decodePolyline) — avoids depending on a second library, same technique as polyline.test.ts.
function encodeValue(value: number): string {
  let v = value < 0 ? ~(value << 1) : value << 1;
  let output = '';
  while (v >= 0x20) {
    output += String.fromCharCode((0x20 | (v & 0x1f)) + 63);
    v >>= 5;
  }
  output += String.fromCharCode(v + 63);
  return output;
}
function encodePath(coords: [number, number][], precision = 6): string {
  const factor = Math.pow(10, precision);
  let output = '';
  let prevLat = 0;
  let prevLon = 0;
  for (const [lat, lon] of coords) {
    const lat6 = Math.round(lat * factor);
    const lon6 = Math.round(lon * factor);
    output += encodeValue(lat6 - prevLat) + encodeValue(lon6 - prevLon);
    prevLat = lat6;
    prevLon = lon6;
  }
  return output;
}

describe('isSameRouteGeometry', () => {
  const straightPath: [number, number][] = [[30, -80], [30.5, -80], [31, -80], [31.5, -80], [32, -80]];
  const parallelFarPath: [number, number][] = [[30, -81], [30.5, -81], [31, -81], [31.5, -81], [32, -81]]; // ~55mi away
  const nearlyIdenticalPath: [number, number][] = [[30, -80.001], [30.5, -80.001], [31, -80.0005], [31.5, -80], [32, -80]];

  it('treats identical encoded strings as the same route immediately', () => {
    const geom = encodePath(straightPath);
    expect(isSameRouteGeometry(geom, geom)).toBe(true);
  });

  it('treats two paths that stay within tolerance throughout as the same route', () => {
    expect(isSameRouteGeometry(encodePath(straightPath), encodePath(nearlyIdenticalPath))).toBe(true);
  });

  it('does NOT treat two genuinely different, parallel roads as the same route even with similar length', () => {
    expect(isSameRouteGeometry(encodePath(straightPath), encodePath(parallelFarPath))).toBe(false);
  });

  it('returns false for unparseable/empty geometry rather than throwing', () => {
    expect(isSameRouteGeometry('', encodePath(straightPath))).toBe(false);
    expect(isSameRouteGeometry('not_a_polyline', 'also_not_one')).toBe(false);
  });
});

describe('buildRouteOptions dedup', () => {
  it('skips an alternate whose path is the same road as another alternate already included, even with slightly different reported mileage/duration', () => {
    const straightPath: [number, number][] = [[30, -80], [30.5, -80], [31, -80], [31.5, -80], [32, -80]];
    const geom1 = encodePath(straightPath);
    const geom2 = encodePath(straightPath.map(([lat, lon]) => [lat, lon + 0.0005] as [number, number])); // same road, trivial rounding diff
    const options = buildRouteOptions({
      ...baseRoute,
      route_alternatives: [
        { index: 1, route_geometry: geom1, distance_miles: 182, duration_minutes: 195 },
        { index: 2, route_geometry: geom2, distance_miles: 184, duration_minutes: 198 },
      ],
    });
    expect(options).toHaveLength(2); // primary + the first alternate only
  });

  it('never dedupes two alternates with similar distance/duration but genuinely different roads', () => {
    const pathA: [number, number][] = [[30, -80], [30.5, -80], [31, -80], [31.5, -80], [32, -80]];
    const pathB: [number, number][] = [[30, -81], [30.5, -81], [31, -81], [31.5, -81], [32, -81]];
    const options = buildRouteOptions({
      ...baseRoute,
      route_alternatives: [
        { index: 1, route_geometry: encodePath(pathA), distance_miles: 182, duration_minutes: 195 },
        { index: 2, route_geometry: encodePath(pathB), distance_miles: 182.1, duration_minutes: 195.2 }, // similar stats, different road
      ],
    });
    expect(options).toHaveLength(3); // primary + both genuinely different alternates
  });

  it('never dedupes a genuinely distinct alternate just because it happens to match the primary', () => {
    const options = buildRouteOptions({
      ...baseRoute,
      total_distance_miles: 100,
      total_duration_minutes: 100,
      route_alternatives: [
        { index: 1, route_geometry: 'alt1_geom', distance_miles: 100, duration_minutes: 100 }, // same stats as primary, different road
      ],
    });
    expect(options).toHaveLength(2);
  });
});

function makeHazard(overrides: Partial<HazardExposure> = {}): HazardExposure {
  return {
    alert_id: 'a1',
    event: 'Flood Watch',
    severity: 'Severe',
    exposure_miles: 0,
    exposure_minutes: 0,
    exposure_method: 'zone_only_uncertain',
    entry_mile: null,
    temporally_relevant: true,
    shared_with_all_routes: false,
    weight: 1.5,
    ...overrides,
  };
}

function makeOption(overrides: Partial<RouteOption> = {}): RouteOption {
  return {
    index: 1,
    label: 'Route 2',
    routeGeometry: 'geom',
    distanceMiles: 110,
    durationMinutes: 128,
    addedDistanceMiles: 8,
    addedDurationMinutes: 15,
    risk: null,
    badge: { kind: 'none' },
    ...overrides,
  };
}

describe('getComparisonOutcomeVisual', () => {
  it('returns a green shield-checkmark for lower_risk_found', () => {
    const visual = getComparisonOutcomeVisual('lower_risk_found');
    expect(visual.icon).toBe('shield-checkmark');
    expect(visual.color).toBe('#22c55e');
    expect(visual.accessibilityLabel.length).toBeGreaterThan(0);
  });

  it('returns a neutral information icon for no_lower_risk_found', () => {
    const visual = getComparisonOutcomeVisual('no_lower_risk_found');
    expect(visual.icon).toBe('information-circle');
    expect(visual.color).toBe('#a1a1aa');
  });

  it('returns a distinct amber help icon for insufficient_evidence', () => {
    const visual = getComparisonOutcomeVisual('insufficient_evidence');
    expect(visual.icon).toBe('help-circle');
    expect(visual.color).toBe('#eab308');
    expect(visual.color).not.toBe(getComparisonOutcomeVisual('no_lower_risk_found').color);
  });

  it('falls back to the neutral treatment for an unknown or missing outcome', () => {
    expect(getComparisonOutcomeVisual(undefined)).toEqual(getComparisonOutcomeVisual('no_lower_risk_found'));
    expect(getComparisonOutcomeVisual(null)).toEqual(getComparisonOutcomeVisual('no_lower_risk_found'));
    expect(getComparisonOutcomeVisual('some_future_outcome')).toEqual(getComparisonOutcomeVisual('no_lower_risk_found'));
  });
});

describe('getAllRelevantAdvisories / getZoneOnlyAdvisories', () => {
  it('returns an empty list when there are no hazard_exposures', () => {
    expect(getAllRelevantAdvisories(makeRisk())).toEqual([]);
    expect(getZoneOnlyAdvisories(makeRisk())).toEqual([]);
  });

  it('returns an empty list for a null/undefined risk', () => {
    expect(getAllRelevantAdvisories(null)).toEqual([]);
    expect(getAllRelevantAdvisories(undefined)).toEqual([]);
  });

  it('includes zone-only advisories whose exact exposure cannot be calculated', () => {
    const risk = makeRisk({
      hazard_exposures: [makeHazard({ alert_id: 'fw1', event: 'Flood Watch', exposure_method: 'zone_only_uncertain' })],
    });
    expect(getZoneOnlyAdvisories(risk)).toHaveLength(1);
    expect(getAllRelevantAdvisories(risk)).toHaveLength(1);
  });

  it('includes precisely-measured polygon advisories alongside zone-only ones', () => {
    const risk = makeRisk({
      hazard_exposures: [
        makeHazard({ alert_id: 'fw1', event: 'Flood Watch', exposure_method: 'zone_only_uncertain' }),
        makeHazard({ alert_id: 'tw1', event: 'Tornado Warning', exposure_method: 'polygon_intersection', exposure_miles: 12 }),
      ],
    });
    const all = getAllRelevantAdvisories(risk);
    expect(all).toHaveLength(2);
    expect(getZoneOnlyAdvisories(risk)).toHaveLength(1);
  });

  it('excludes hazards whose timing means they will not actually be active when the route arrives', () => {
    const risk = makeRisk({
      hazard_exposures: [makeHazard({ alert_id: 'expired1', temporally_relevant: false })],
    });
    expect(getAllRelevantAdvisories(risk)).toEqual([]);
  });

  it('deduplicates by alert_id', () => {
    const risk = makeRisk({
      hazard_exposures: [
        makeHazard({ alert_id: 'dup1' }),
        makeHazard({ alert_id: 'dup1' }),
      ],
    });
    expect(getAllRelevantAdvisories(risk)).toHaveLength(1);
  });

  it('handles multiple distinct advisories affecting the same route (multi-warning scenario)', () => {
    const risk = makeRisk({
      hazard_exposures: [
        makeHazard({ alert_id: 'fw1', event: 'Flood Watch', exposure_method: 'zone_only_uncertain' }),
        makeHazard({ alert_id: 'wa1', event: 'Wind Advisory', exposure_method: 'zone_only_uncertain' }),
        makeHazard({ alert_id: 'tw1', event: 'Tornado Warning', exposure_method: 'polygon_intersection', exposure_miles: 20 }),
      ],
    });
    expect(getAllRelevantAdvisories(risk)).toHaveLength(3);
    expect(getZoneOnlyAdvisories(risk)).toHaveLength(2);
  });
});

describe('formatAdvisorySummary', () => {
  it('returns an empty string for no advisories', () => {
    expect(formatAdvisorySummary([])).toBe('');
  });

  it('names the single advisory directly when there is only one', () => {
    expect(formatAdvisorySummary([makeHazard({ event: 'Flood Watch' })])).toBe('1 active advisory: Flood Watch');
  });

  it('shows a compact count when there are multiple advisories (avoids clutter)', () => {
    const advisories = [makeHazard({ alert_id: 'a' }), makeHazard({ alert_id: 'b' }), makeHazard({ alert_id: 'c' })];
    expect(formatAdvisorySummary(advisories)).toBe('3 active advisories');
  });
});

describe('formatAdvisoryDetailLine', () => {
  it('labels a zone-only advisory as area-wide with unmapped exact impact', () => {
    const line = formatAdvisoryDetailLine(makeHazard({ event: 'Flood Watch', exposure_method: 'zone_only_uncertain' }));
    expect(line).toContain('Flood Watch');
    expect(line).toContain('not precisely mapped');
  });

  it('includes the real exposure distance for a precisely-measured polygon advisory', () => {
    const line = formatAdvisoryDetailLine(
      makeHazard({ event: 'Tornado Warning', exposure_method: 'polygon_intersection', exposure_miles: 12.4 })
    );
    expect(line).toBe('Tornado Warning (~12 mi along this route)');
  });

  it('omits a distance suffix when a polygon advisory somehow has zero measured miles', () => {
    const line = formatAdvisoryDetailLine(
      makeHazard({ event: 'Severe Thunderstorm Warning', exposure_method: 'polygon_intersection', exposure_miles: 0 })
    );
    expect(line).toBe('Severe Thunderstorm Warning');
  });
});

describe('getUncertaintyDisplayText', () => {
  it('surfaces the real backend-provided uncertainty reason verbatim', () => {
    const risk = makeRisk({ uncertain: true, uncertainty_reason: 'Weather coverage gap of 45 miles could hide an undetected hazard.' });
    expect(getUncertaintyDisplayText(risk)).toBe('Weather coverage gap of 45 miles could hide an undetected hazard.');
  });

  it('falls back to a generic message only when no reason was actually provided', () => {
    const risk = makeRisk({ uncertain: true, uncertainty_reason: null });
    expect(getUncertaintyDisplayText(risk)).toBe('Weather data incomplete for this route.');
  });

  it('never throws for a missing risk object', () => {
    expect(getUncertaintyDisplayText(null)).toBe('Weather data incomplete for this route.');
    expect(getUncertaintyDisplayText(undefined)).toBe('Weather data incomplete for this route.');
  });
});

describe('buildCardAccessibilityLabel (accessibility)', () => {
  it('includes the route label, distance, and duration', () => {
    const label = buildCardAccessibilityLabel(makeOption({ label: 'Route 2', distanceMiles: 110.4, durationMinutes: 128 }));
    expect(label).toContain('Route 2');
    expect(label).toContain('110 miles');
    expect(label).toContain('128 minutes');
  });

  it('describes the risk level using the calculated-exposure framing, never an unqualified safety claim', () => {
    const label = buildCardAccessibilityLabel(makeOption({ risk: makeRisk({ risk_level: 'low' }) }));
    expect(label).toContain('calculated weather-exposure risk level: low');
  });

  it('describes a lower_risk badge including the point improvement', () => {
    const label = buildCardAccessibilityLabel(
      makeOption({ badge: { kind: 'lower_risk', pointsBetter: 42 } })
    );
    expect(label).toContain('lower weather exposure');
    expect(label).toContain('42 points better');
  });

  it('describes a restricted badge clearly for screen readers', () => {
    const label = buildCardAccessibilityLabel(makeOption({ badge: { kind: 'restricted' } }));
    expect(label).toContain('restricted');
    expect(label).toContain('not suitable for this vehicle');
  });

  it('includes the real uncertainty reason for an uncertain badge, not a generic placeholder', () => {
    const label = buildCardAccessibilityLabel(
      makeOption({
        badge: { kind: 'uncertain' },
        risk: makeRisk({ uncertain: true, uncertainty_reason: 'Vehicle height/clearance could not be verified for this route.' }),
      })
    );
    expect(label).toContain('Vehicle height/clearance could not be verified for this route.');
  });

  it('never throws when risk is null', () => {
    expect(() => buildCardAccessibilityLabel(makeOption({ risk: null, badge: { kind: 'none' } }))).not.toThrow();
  });
});



describe('buildGoogleMapsDirectionsUrl startNavigation', () => {
  it('adds dir_action=navigate only when asked, and never changes the default URL', () => {
    const { buildGoogleMapsDirectionsUrl } = require('../app/utils/routeComparison');
    expect(buildGoogleMapsDirectionsUrl(null, 'Key West, FL', [])).not.toContain('dir_action');
    expect(buildGoogleMapsDirectionsUrl(null, 'Key West, FL', [], [], true)).toContain('dir_action=navigate');
  });
});
