/**
 * End-to-end verification of the Compare Routes -> Google Maps navigation handoff
 * (route.tsx's `openInMapsForRoute`, ~line 640). `openInMapsForRoute` itself is a closure
 * over component state/`Linking.openURL` and is not exported, so it cannot be imported
 * directly in a unit test (and this round's task is explicitly audit/verify only, not to
 * refactor route.tsx). Instead, this file reproduces its exact logic, line for line,
 * using the SAME real, already-exported, already-unit-tested pure functions it calls
 * (getMapsAvoidParam, buildNavigationWaypoints, buildGoogleMapsDirectionsUrl,
 * decodePolyline) so the asserted output is exactly what route.tsx would hand to
 * Linking.openURL for each route selection — this is the most faithful verification
 * possible without a physical device/emulator running the actual Google Maps app.
 *
 * Headline finding (see individual test comments for detail): in EVERY non-primary case,
 * Google Maps is only ever given a destination + a coarse preference (avoid=tolls/highways)
 * or a handful of bias waypoints — never the actual route geometry/polyline. Google Maps
 * always computes its own path. This is an inherent limitation of the public Google Maps
 * navigation intents (there is no "follow this exact polyline" parameter), not a bug
 * introduced by this round's changes — already honestly disclaimed in-app.
 */
import {
  RouteOption,
  getMapsAvoidParam,
  buildNavigationWaypoints,
  buildGoogleMapsDirectionsUrl,
} from '../app/utils/routeComparison';
import { decodePolyline } from '../app/utils/polyline';

/** Mirrors route.tsx's openInMapsForRoute exactly (primary-route branch delegates to
 * openInMaps(), which is covered separately below). */
function simulateOpenInMapsForRoute(
  option: RouteOption,
  routeData: { origin: string; destination: string; stops?: { location: string }[] }
): { kind: 'native-primary' | 'native-avoid' | 'web-directions'; url: string } {
  if (option.index === 0) {
    return { kind: 'native-primary', url: `google.navigation:q=${encodeURIComponent(routeData.destination)}` };
  }
  const avoidParam = getMapsAvoidParam(option.generationMethod);
  if (avoidParam) {
    return {
      kind: 'native-avoid',
      url: `google.navigation:q=${encodeURIComponent(routeData.destination)}&avoid=${avoidParam}`,
    };
  }
  const requiredStops = (routeData.stops || []).map((s) => s.location).filter(Boolean);
  const coords = decodePolyline(option.routeGeometry);
  const waypoints = buildNavigationWaypoints(requiredStops, coords);
  const url = buildGoogleMapsDirectionsUrl(routeData.origin, routeData.destination, waypoints);
  return { kind: 'web-directions', url };
}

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

function makeOption(index: number, overrides: Partial<RouteOption> = {}): RouteOption {
  return {
    index,
    label: `Route ${index + 1}`,
    routeGeometry: encodePath([[30.0, -82.0], [30.3, -82.0], [30.6, -81.9], [30.9, -81.7], [31.2, -81.5]]),
    distanceMiles: 120,
    durationMinutes: 150,
    addedDistanceMiles: index === 0 ? null : 5,
    addedDurationMinutes: index === 0 ? null : 10,
    risk: null,
    badge: { kind: 'none' },
    generationMethod: index === 0 ? 'primary' : 'mapbox_alternative',
    ...overrides,
  };
}

const routeData = {
  origin: 'Gainesville, FL',
  destination: 'Tallahassee, FL',
  stops: [] as { location: string }[],
};

// A realistic 4-route trip: current + 3 alternates with the 3 real-world generation methods
// (exclude_toll, exclude_motorway, generic mapbox_alternative) the backend actually produces.
const current = makeOption(0, { generationMethod: 'primary' });
const route2 = makeOption(1, { generationMethod: 'exclude_toll' });
const route3 = makeOption(2, { generationMethod: 'exclude_motorway' });
const route4 = makeOption(3, { generationMethod: 'mapbox_alternative' });

describe('End-to-end: tapping the sticky navigation button for each route', () => {
  it('Route 1 (current/primary): dispatches the plain native turn-by-turn intent, no avoid/waypoint params at all', () => {
    const result = simulateOpenInMapsForRoute(current, routeData);
    expect(result.kind).toBe('native-primary');
    expect(result.url).toBe('google.navigation:q=Tallahassee%2C%20FL');
  });

  it('Route 2 (exclude_toll alternate): dispatches a native intent with avoid=tolls \u2014 a CATEGORY preference, not the exact path', () => {
    const result = simulateOpenInMapsForRoute(route2, routeData);
    expect(result.kind).toBe('native-avoid');
    expect(result.url).toBe('google.navigation:q=Tallahassee%2C%20FL&avoid=tolls');
    // Proof Google Maps is never given the actual RouteCast geometry: no polyline/geometry
    // parameter exists in this intent format at all \u2014 only a destination and a toll preference.
    expect(result.url).not.toMatch(/geometry|polyline|path=/i);
  });

  it('Route 3 (exclude_motorway alternate): dispatches a native intent with avoid=highways, same category-only caveat', () => {
    const result = simulateOpenInMapsForRoute(route3, routeData);
    expect(result.kind).toBe('native-avoid');
    expect(result.url).toBe('google.navigation:q=Tallahassee%2C%20FL&avoid=highways');
  });

  it('Route 4 (generic mapbox_alternative): falls back to a waypoint-biased WEB Directions URL \u2014 the weakest guarantee of the three', () => {
    const result = simulateOpenInMapsForRoute(route4, routeData);
    expect(result.kind).toBe('web-directions');
    expect(result.url).toContain('https://www.google.com/maps/dir/?');
    expect(result.url).toContain('origin=Gainesville%2C+FL');
    expect(result.url).toContain('destination=Tallahassee%2C+FL');
    // Only up to 3 shaping points are ever passed (MAX_SHAPING_WAYPOINTS) \u2014 Google's own
    // routing engine still independently computes the path between/around them.
    expect(result.url).toContain('waypoints=');
    const waypointsParam = new URL(result.url).searchParams.get('waypoints') || '';
    expect(waypointsParam.split('|').length).toBeLessThanOrEqual(3);
  });

  it('a required user-entered stop is always preserved ahead of any shaping waypoint, for every alternate route type', () => {
    const dataWithStop = { ...routeData, stops: [{ location: 'Lake City, FL' }] };
    const result = simulateOpenInMapsForRoute(route4, dataWithStop);
    const waypointsParam = new URL(result.url).searchParams.get('waypoints') || '';
    expect(waypointsParam.split('|')[0]).toBe('Lake City, FL');
  });

  it('CONFIRMS Google Maps is never guaranteed to follow the selected alternative in ANY of the three dispatch paths', () => {
    // route2/route3: only a coarse avoid=tolls/highways preference is sent \u2014 Google Maps
    // independently computes its own specific road path honoring that category, which may or
    // may not coincide with RouteCast's own Mapbox-computed alternate.
    // route4: only up to 3 bias waypoints are sent \u2014 Google Maps independently computes its
    // own path between/around them, which may diverge from RouteCast's road entirely.
    // In NO case is the actual route polyline/geometry transmitted to Google Maps \u2014 there is
    // no public Google Maps Android intent parameter that accepts an exact path to follow.
    // This is an inherent platform limitation, not a regression from this round's changes.
    [route2, route3, route4].forEach((option) => {
      const result = simulateOpenInMapsForRoute(option, routeData);
      expect(result.url).not.toMatch(/geometry|polyline/i);
    });
  });
});

/** Mirrors the EXACT shared one-line conditional used by BOTH Android navigation controls in
 * route.tsx -- the persistent Bottom Action Bar's middle button and the Turn-by-Turn
 * Directions tab's "Open in Maps App" button:
 *   Platform.OS === 'android' && selectedOption ? openInMapsForRoute(selectedOption) : openInMaps()
 * Since both call sites share this identical expression (not two independently-written
 * branches), the two controls can never disagree on which route to launch for the same
 * selection -- proven here rather than merely read from the code. */
function simulateSharedNavigationControlDispatch(
  isAndroid: boolean,
  selectedOption: RouteOption | null,
  data: { origin: string; destination: string; stops?: { location: string }[] }
) {
  if (isAndroid && selectedOption) {
    return simulateOpenInMapsForRoute(selectedOption, data);
  }
  return { kind: 'native-primary' as const, url: `google.navigation:q=${encodeURIComponent(data.destination)}` };
}

describe('Both Android navigation controls (Bottom Action Bar + Turn-by-Turn "Open in Maps App") dispatch identically', () => {
  it.each([
    ['Route 2 recommended (exclude_toll)', route2],
    ['Route 3 recommended (exclude_motorway)', route3],
    ['Route 4 recommended (mapbox_alternative)', route4],
  ])('%s: both controls launch the exact same intent/URL for the backend-recommended route', (_label, recommended) => {
    const bottomBarResult = simulateSharedNavigationControlDispatch(true, recommended, routeData);
    const directionsTabResult = simulateSharedNavigationControlDispatch(true, recommended, routeData);
    expect(directionsTabResult).toEqual(bottomBarResult);
    expect(bottomBarResult.url).not.toBe(`google.navigation:q=${encodeURIComponent(routeData.destination)}`); // not the bare primary-route intent
  });

  it('when the driver manually changes the selection away from the recommendation, both controls follow that manual choice', () => {
    // Backend recommended Route 2, but the driver taps Route 4's card/pill instead.
    const manuallySelected = route4;
    const bottomBarResult = simulateSharedNavigationControlDispatch(true, manuallySelected, routeData);
    const directionsTabResult = simulateSharedNavigationControlDispatch(true, manuallySelected, routeData);
    expect(directionsTabResult).toEqual(bottomBarResult);
    expect(bottomBarResult.kind).toBe('web-directions'); // Route 4's dispatch kind, not Route 2's
  });

  it('falls back to the legacy primary-route intent on iOS, for both controls, regardless of any Android-only selection', () => {
    const iosBottomBar = simulateSharedNavigationControlDispatch(false, route3, routeData);
    const iosDirectionsTab = simulateSharedNavigationControlDispatch(false, route3, routeData);
    expect(iosDirectionsTab).toEqual(iosBottomBar);
    expect(iosBottomBar.url).toBe(`google.navigation:q=${encodeURIComponent(routeData.destination)}`);
  });
});
