/**
 * Verifies the Android route.tsx selection-initialization behavior: the useEffect that sets
 * `selectedRouteIndex` to the backend-recommended route's index whenever routeOptions/
 * recommendedOption are freshly computed (a NEW trip loaded), while never re-firing (and so
 * never clobbering a deliberate in-trip selection) just because the driver tapped a different
 * card/pill while viewing the SAME trip.
 *
 * route.tsx's actual useEffect isn't exported (it's a closure over component state), so this
 * mirrors its exact logic against the real, already-exported pure functions it's built on
 * (getRecommendedOption, buildRouteOptions) — the same verification technique already used in
 * navigationHandoff.e2e.test.ts for openInMapsForRoute.
 */
import {
  buildRouteOptions,
  getRecommendedOption,
  RouteOption,
  RouteWeatherResponseLike,
  WeatherRerouteAssessment,
} from '../app/utils/routeComparison';

/** Mirrors route.tsx's:
 *   useEffect(() => {
 *     if (!recommendedOption) return;
 *     const idx = routeOptions.indexOf(recommendedOption);
 *     if (idx !== -1) setSelectedRouteIndex(idx);
 *   }, [recommendedOption, routeOptions]);
 * React only re-runs an effect when a dependency's reference changes — recommendedOption/
 * routeOptions are memoized off routeData, so passing the SAME references for both simulates
 * "still viewing the same trip" (effect does not re-fire), and passing NEW references
 * simulates "a new trip's data just loaded" (effect re-fires and re-initializes selection).
 */
function simulateSelectionEffect(
  priorSelectedIndex: number,
  prevDeps: { recommendedOption: RouteOption | null; routeOptions: RouteOption[] } | null,
  nextDeps: { recommendedOption: RouteOption | null; routeOptions: RouteOption[] }
): number {
  const sameTrip =
    prevDeps !== null &&
    prevDeps.recommendedOption === nextDeps.recommendedOption &&
    prevDeps.routeOptions === nextDeps.routeOptions;
  if (sameTrip) return priorSelectedIndex; // effect does not re-fire — deliberate selection preserved
  if (!nextDeps.recommendedOption) return priorSelectedIndex;
  const idx = nextDeps.routeOptions.indexOf(nextDeps.recommendedOption);
  return idx !== -1 ? idx : priorSelectedIndex;
}

function makeAssessment(overrides: Partial<WeatherRerouteAssessment> = {}): WeatherRerouteAssessment {
  return {
    schema_version: 2,
    routes: [],
    recommended_route_index: null,
    reroute_recommended: false,
    message: 'No safer alternate route found.',
    uncertain: false,
    ...overrides,
  };
}

const tripWithThreeAlternates: RouteWeatherResponseLike = {
  route_geometry: 'primary_geom',
  total_distance_miles: 200,
  total_duration_minutes: 240,
  route_alternatives: [
    { index: 1, route_geometry: 'alt1_geom', distance_miles: 205, duration_minutes: 235 },
    { index: 2, route_geometry: 'alt2_geom', distance_miles: 210, duration_minutes: 250 },
    { index: 3, route_geometry: 'alt3_geom', distance_miles: 215, duration_minutes: 260 },
  ],
};

describe('route.tsx selection-initialization effect (fixes the reported default-selection bug)', () => {
  it('initializes to Route 2 when it is the backend-recommended alternative', () => {
    const weather_reroute = makeAssessment({ comparison_outcome: 'lower_risk_found', recommended_route_index: 1 });
    const routeOptions = buildRouteOptions({ ...tripWithThreeAlternates, weather_reroute });
    const recommendedOption = getRecommendedOption(routeOptions, weather_reroute);
    const selected = simulateSelectionEffect(0, null, { recommendedOption, routeOptions });
    expect(selected).toBe(1);
    expect(routeOptions[selected].index).toBe(1);
  });

  it('initializes to Route 3 when it is the backend-recommended alternative', () => {
    const weather_reroute = makeAssessment({ comparison_outcome: 'lower_risk_found', recommended_route_index: 2 });
    const routeOptions = buildRouteOptions({ ...tripWithThreeAlternates, weather_reroute });
    const recommendedOption = getRecommendedOption(routeOptions, weather_reroute);
    const selected = simulateSelectionEffect(0, null, { recommendedOption, routeOptions });
    expect(selected).toBe(2);
    expect(routeOptions[selected].index).toBe(2);
  });

  it('initializes to Route 4 when it is the backend-recommended alternative', () => {
    const weather_reroute = makeAssessment({ comparison_outcome: 'lower_risk_found', recommended_route_index: 3 });
    const routeOptions = buildRouteOptions({ ...tripWithThreeAlternates, weather_reroute });
    const recommendedOption = getRecommendedOption(routeOptions, weather_reroute);
    const selected = simulateSelectionEffect(0, null, { recommendedOption, routeOptions });
    expect(selected).toBe(3);
    expect(routeOptions[selected].index).toBe(3);
  });

  it('initializes to the current route (index 0) when no safer alternative was found', () => {
    const weather_reroute = makeAssessment({ comparison_outcome: 'no_lower_risk_found', recommended_route_index: null });
    const routeOptions = buildRouteOptions({ ...tripWithThreeAlternates, weather_reroute });
    const recommendedOption = getRecommendedOption(routeOptions, weather_reroute);
    const selected = simulateSelectionEffect(0, null, { recommendedOption, routeOptions });
    expect(selected).toBe(0);
  });

  it('initializes to the only route when no alternatives exist at all', () => {
    const singleRouteTrip: RouteWeatherResponseLike = {
      route_geometry: 'only_geom',
      total_distance_miles: 50,
      total_duration_minutes: 60,
    };
    const routeOptions = buildRouteOptions(singleRouteTrip);
    expect(routeOptions).toHaveLength(1);
    const recommendedOption = getRecommendedOption(routeOptions, null);
    const selected = simulateSelectionEffect(0, null, { recommendedOption, routeOptions });
    expect(selected).toBe(0);
  });

  it('never overrides a deliberate in-trip selection while still viewing the SAME trip', () => {
    const weather_reroute = makeAssessment({ comparison_outcome: 'lower_risk_found', recommended_route_index: 1 });
    const routeOptions = buildRouteOptions({ ...tripWithThreeAlternates, weather_reroute });
    const recommendedOption = getRecommendedOption(routeOptions, weather_reroute);
    const deps = { recommendedOption, routeOptions };

    // Initial load selects the recommendation (Route 2).
    let selected = simulateSelectionEffect(0, null, deps);
    expect(selected).toBe(1);

    // Driver deliberately taps Route 4's card/pill — a re-render happens, but routeOptions/
    // recommendedOption references are UNCHANGED (same trip), so the effect must not re-fire.
    selected = 3; // the driver's own tap, not the effect
    selected = simulateSelectionEffect(selected, deps, deps);
    expect(selected).toBe(3); // preserved, not reset back to the recommendation
  });

  it('preserves the selected route after opening and closing the Route Map modal', () => {
    // Opening/closing the map modal only toggles a separate `showCompareRoutes` boolean —
    // it is not a dependency of the selection effect, so it can never trigger a reset.
    const weather_reroute = makeAssessment({ comparison_outcome: 'lower_risk_found', recommended_route_index: 1 });
    const routeOptions = buildRouteOptions({ ...tripWithThreeAlternates, weather_reroute });
    const recommendedOption = getRecommendedOption(routeOptions, weather_reroute);
    const deps = { recommendedOption, routeOptions };

    let selected = simulateSelectionEffect(0, null, deps);
    expect(selected).toBe(1);

    // Driver taps Route 3 on the map, then closes the modal (showCompareRoutes: true -> false).
    selected = 2;
    // Modal close is just a boolean flip elsewhere in the component; routeOptions/
    // recommendedOption are the same references as before, so re-running the effect with
    // identical deps must be a no-op.
    selected = simulateSelectionEffect(selected, deps, deps);
    expect(selected).toBe(2); // still Route 3 after returning from the map
  });

  it('re-initializes to the new recommendation when an entirely new trip loads', () => {
    const weather_reroute1 = makeAssessment({ comparison_outcome: 'lower_risk_found', recommended_route_index: 1 });
    const routeOptions1 = buildRouteOptions({ ...tripWithThreeAlternates, weather_reroute: weather_reroute1 });
    const recommendedOption1 = getRecommendedOption(routeOptions1, weather_reroute1);
    const deps1 = { recommendedOption: recommendedOption1, routeOptions: routeOptions1 };

    let selected = simulateSelectionEffect(0, null, deps1);
    expect(selected).toBe(1);
    selected = 3; // driver browses Route 4 on this trip

    // A brand-new trip is searched — routeOptions/recommendedOption are freshly computed
    // (new object references), recommending Route 3 this time.
    const weather_reroute2 = makeAssessment({ comparison_outcome: 'lower_risk_found', recommended_route_index: 2 });
    const routeOptions2 = buildRouteOptions({ ...tripWithThreeAlternates, weather_reroute: weather_reroute2 });
    const recommendedOption2 = getRecommendedOption(routeOptions2, weather_reroute2);
    const deps2 = { recommendedOption: recommendedOption2, routeOptions: routeOptions2 };

    selected = simulateSelectionEffect(selected, deps1, deps2);
    expect(selected).toBe(2); // reset to the NEW trip's recommendation, not stuck on the old trip's Route 4
  });
});
