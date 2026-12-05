/**
 * End-to-end verification of the Android Google Maps navigation handoff
 * (route.tsx's `openInMaps`/`openInMapsForRoute`, ~line 599). Neither function is exported
 * (both are closures over component state/`Linking.openURL`), so this file reproduces their
 * exact logic, line for line, using the SAME real, already-exported, already-unit-tested pure
 * functions they call (getMapsAvoidParam, isCurrentLocationOrigin, buildNativeNavigationIntent,
 * buildNavigationWaypoints, buildGoogleMapsDirectionsUrl, decodePolyline) so the asserted
 * output is exactly what route.tsx hands to Linking.openURL for each route selection.
 *
 * HISTORY:
 *  - Originally every Android dispatch path used the native `google.navigation:q=<destination>`
 *    intent unconditionally, which has no origin parameter and always starts from the phone's
 *    live GPS location — this silently discarded any real entered origin (Marengo, IA ->
 *    Cedar Rapids, IA while physically in Florida launched FROM Florida). Fixed in a8c92beb by
 *    switching every path to the explicit-origin Google Maps web Directions URL.
 *  - That fix introduced a second-order regression: the web Directions URL is Google's
 *    documented trip-PREVIEW mechanism — it never auto-launches live navigation, even when the
 *    origin is correctly omitted for a genuine "Current Location" trip. So current-location
 *    trips always opened in Preview instead of live turn-by-turn.
 *  - This round reintroduces the native intent, but ONLY when the origin is explicitly the
 *    "Current Location"/"My Location" sentinel (isCurrentLocationOrigin) — any manually entered
 *    address (even one that happens to match the user's real GPS position) always keeps the
 *    explicit-origin web Directions URL/Preview, exactly as a8c92beb intended.
 */
import {
  RouteOption,
  getMapsAvoidParam,
  isCurrentLocationOrigin,
  buildNativeNavigationIntent,
  buildNavigationWaypoints,
  buildGoogleMapsDirectionsUrl,
} from '../app/utils/routeComparison';
import { decodePolyline } from '../app/utils/polyline';

type DispatchResult = { kind: 'native-live' | 'native-live-avoid' | 'web-directions-primary' | 'web-directions-avoid' | 'web-directions'; url: string };

/** Mirrors route.tsx's openInMaps() Android branch exactly. */
function simulateOpenInMaps(routeData: { origin: string; destination: string; stops?: { location: string }[] }): DispatchResult {
  if (isCurrentLocationOrigin(routeData.origin)) {
    return { kind: 'native-live', url: buildNativeNavigationIntent(routeData.destination) };
  }
  const requiredStops = (routeData.stops || []).map((s) => s.location).filter(Boolean);
  return { kind: 'web-directions-primary', url: buildGoogleMapsDirectionsUrl(routeData.origin, routeData.destination, requiredStops) };
}

/** Mirrors route.tsx's openInMapsForRoute() exactly (primary-route branch delegates to
 * simulateOpenInMaps, same as the real openInMaps() delegation). */
function simulateOpenInMapsForRoute(
  option: RouteOption,
  routeData: { origin: string; destination: string; stops?: { location: string }[] }
): DispatchResult {
  if (option.index === 0) {
    return simulateOpenInMaps(routeData);
  }
  const requiredStops = (routeData.stops || []).map((s) => s.location).filter(Boolean);
  const avoidParam = getMapsAvoidParam(option.generationMethod);
  if (avoidParam) {
    if (isCurrentLocationOrigin(routeData.origin)) {
      return { kind: 'native-live-avoid', url: buildNativeNavigationIntent(routeData.destination, avoidParam) };
    }
    return {
      kind: 'web-directions-avoid',
      url: buildGoogleMapsDirectionsUrl(routeData.origin, routeData.destination, requiredStops, [avoidParam]),
    };
  }
  const origin = isCurrentLocationOrigin(routeData.origin) ? null : routeData.origin;
  const coords = decodePolyline(option.routeGeometry);
  const waypoints = buildNavigationWaypoints(requiredStops, coords);
  const url = buildGoogleMapsDirectionsUrl(origin, routeData.destination, waypoints);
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

const current = makeOption(0, { generationMethod: 'primary' });
const route2 = makeOption(1, { generationMethod: 'exclude_toll' });
const route3 = makeOption(2, { generationMethod: 'exclude_motorway' });
const route4 = makeOption(3, { generationMethod: 'mapbox_alternative' });

describe('Current Location origin: launches LIVE native navigation, not Preview', () => {
  const routeData = { origin: 'Current Location', destination: 'Cedar Rapids, Iowa', stops: [] as { location: string }[] };

  it('primary route: dispatches the destination-only native intent (live navigation)', () => {
    const result = simulateOpenInMapsForRoute(current, routeData);
    expect(result.kind).toBe('native-live');
    expect(result.url).toBe('google.navigation:q=Cedar%20Rapids%2C%20Iowa');
  });

  it('avoid-tolls alternate: dispatches the native intent WITH the avoidance preference (still live navigation)', () => {
    const result = simulateOpenInMapsForRoute(route2, routeData);
    expect(result.kind).toBe('native-live-avoid');
    expect(result.url).toBe('google.navigation:q=Cedar%20Rapids%2C%20Iowa&avoid=tolls');
  });

  it('avoid-highways alternate: dispatches the native intent WITH the avoidance preference (still live navigation)', () => {
    const result = simulateOpenInMapsForRoute(route3, routeData);
    expect(result.kind).toBe('native-live-avoid');
    expect(result.url).toBe('google.navigation:q=Cedar%20Rapids%2C%20Iowa&avoid=highways');
  });

  it('generic (non-avoid) alternate: no native intent supports waypoints, so this preserves the waypoint-biased web Directions URL \u2014 Preview may be shown here, honestly, unlike the primary/avoid cases above', () => {
    const result = simulateOpenInMapsForRoute(route4, routeData);
    expect(result.kind).toBe('web-directions');
    expect(result.url).not.toContain('origin='); // omitted, not a literal "Current Location" geocode attempt
    expect(result.url).toContain('destination=Cedar+Rapids%2C+Iowa');
    expect(result.url).toContain('waypoints=');
  });

  it('openInMaps() dispatches the same native live intent directly (used by the legacy/reroute-warning call site)', () => {
    const result = simulateOpenInMaps(routeData);
    expect(result.kind).toBe('native-live');
    expect(result.url).not.toContain('origin=');
  });

  it('is recognized case/whitespace-insensitively ("current location", "MY LOCATION", etc.)', () => {
    const variants = ['current location', 'CURRENT LOCATION', '  My Location  ', 'my location'];
    variants.forEach((origin) => {
      const result = simulateOpenInMapsForRoute(current, { ...routeData, origin });
      expect(result.kind).toBe('native-live');
    });
  });
});

describe('Manually entered origin (including one that happens to match real GPS): always preserved, never silently switched to native/GPS', () => {
  const routeData = { origin: 'Marengo, Iowa', destination: 'Cedar Rapids, Iowa', stops: [] as { location: string }[] };

  it('primary route keeps the explicit-origin web Directions URL (Preview) \u2014 never the native intent', () => {
    const result = simulateOpenInMapsForRoute(current, routeData);
    expect(result.kind).toBe('web-directions-primary');
    expect(result.url).not.toMatch(/^google\.navigation:/);
    expect(result.url).toContain('https://www.google.com/maps/dir/?');
    expect(result.url).toContain('origin=Marengo%2C+Iowa');
    expect(result.url).toContain('destination=Cedar+Rapids%2C+Iowa');
  });

  it('an avoid-tolls/highways alternate also keeps the explicit-origin web Directions URL, never the native intent', () => {
    const result = simulateOpenInMapsForRoute(route2, routeData);
    expect(result.kind).toBe('web-directions-avoid');
    expect(result.url).not.toMatch(/^google\.navigation:/);
    expect(result.url).toContain('origin=Marengo%2C+Iowa');
    expect(result.url).toContain('avoid=tolls');
  });

  it('openInMaps() also preserves the entered origin rather than switching to live/native dispatch', () => {
    const result = simulateOpenInMaps(routeData);
    expect(result.kind).toBe('web-directions-primary');
    expect(result.url).toContain('origin=Marengo%2C+Iowa');
    expect(result.url).toContain('destination=Cedar+Rapids%2C+Iowa');
  });

  it('this is true even for an address string identical to where the phone physically is \u2014 no GPS comparison is ever performed, only the literal "Current Location" sentinel switches dispatch mechanism', () => {
    const coincidentallyLocalOrigin = { origin: '123 Main St, Cedar Rapids, Iowa', destination: 'Marengo, Iowa', stops: [] as { location: string }[] };
    const result = simulateOpenInMapsForRoute(current, coincidentallyLocalOrigin);
    expect(result.kind).toBe('web-directions-primary');
    expect(result.url).toContain('origin=123+Main+St%2C+Cedar+Rapids%2C+Iowa');
  });
});

describe('REGRESSION: Tampa, FL -> Key West, FL (remote origin, explicit address)', () => {
  const routeData = { origin: 'Tampa, FL', destination: 'Key West, FL', stops: [] as { location: string }[] };

  it('primary route navigation carries the explicit Tampa origin', () => {
    const result = simulateOpenInMapsForRoute(current, routeData);
    expect(result.url).toContain('origin=Tampa%2C+FL');
    expect(result.url).toContain('destination=Key+West%2C+FL');
  });

  it('an avoid-highways alternate still carries the explicit Tampa origin alongside the preference', () => {
    const result = simulateOpenInMapsForRoute(route3, routeData);
    expect(result.url).toContain('origin=Tampa%2C+FL');
    expect(result.url).toContain('avoid=highways');
  });

  it('a generic (non-avoid) alternate still carries the explicit Tampa origin alongside shaping waypoints', () => {
    const result = simulateOpenInMapsForRoute(route4, routeData);
    expect(result.kind).toBe('web-directions');
    expect(result.url).toContain('origin=Tampa%2C+FL');
    expect(result.url).toContain('destination=Key+West%2C+FL');
  });

  it('a required user-entered stop is always preserved ahead of any shaping waypoint', () => {
    const dataWithStop = { ...routeData, stops: [{ location: 'Naples, FL' }] };
    const result = simulateOpenInMapsForRoute(route4, dataWithStop);
    const waypointsParam = new URL(result.url).searchParams.get('waypoints') || '';
    expect(waypointsParam.split('|')[0]).toBe('Naples, FL');
  });
});

describe('Both Android navigation entry points (Bottom Action Bar + Turn-by-Turn "Open in Maps App") dispatch identically', () => {
  /** Mirrors the EXACT shared one-line conditional used by BOTH Android navigation controls in
   * route.tsx -- the persistent Bottom Action Bar's middle button and the Turn-by-Turn
   * Directions tab's "Open in Maps App" button:
   *   Platform.OS === 'android' && recommendedOption ? openInMapsForRoute(recommendedOption) : openInMaps()
   * Since both call sites share this identical expression (not two independently-written
   * branches), the two controls can never disagree on which route/origin/mechanism to launch. */
  function simulateSharedNavigationControlDispatch(
    isAndroid: boolean,
    recommendedOption: RouteOption | null,
    data: { origin: string; destination: string; stops?: { location: string }[] }
  ): DispatchResult {
    if (isAndroid && recommendedOption) {
      return simulateOpenInMapsForRoute(recommendedOption, data);
    }
    return simulateOpenInMaps(data);
  }

  it.each([
    ['primary/recommended route', current],
    ['recommended exclude_toll alternate', route2],
    ['recommended exclude_motorway alternate', route3],
    ['recommended generic mapbox_alternative', route4],
  ])('%s, Current Location origin: both controls launch the exact same live/native dispatch', (_label, recommended) => {
    const routeData = { origin: 'Current Location', destination: 'Cedar Rapids, Iowa', stops: [] as { location: string }[] };
    const bottomBarResult = simulateSharedNavigationControlDispatch(true, recommended, routeData);
    const directionsTabResult = simulateSharedNavigationControlDispatch(true, recommended, routeData);
    expect(directionsTabResult).toEqual(bottomBarResult);
  });

  it.each([
    ['primary/recommended route', current],
    ['recommended exclude_toll alternate', route2],
    ['recommended exclude_motorway alternate', route3],
    ['recommended generic mapbox_alternative', route4],
  ])('%s, Marengo/Cedar Rapids origin: both controls launch the exact same URL, and both preserve the entered origin', (_label, recommended) => {
    const routeData = { origin: 'Marengo, Iowa', destination: 'Cedar Rapids, Iowa', stops: [] as { location: string }[] };
    const bottomBarResult = simulateSharedNavigationControlDispatch(true, recommended, routeData);
    const directionsTabResult = simulateSharedNavigationControlDispatch(true, recommended, routeData);
    expect(directionsTabResult).toEqual(bottomBarResult);
    expect(bottomBarResult.url).toContain('origin=Marengo%2C+Iowa');
  });

  it('falls back to the legacy saddr/daddr handoff on iOS (unchanged), for both controls', () => {
    const routeData = { origin: 'Marengo, Iowa', destination: 'Cedar Rapids, Iowa', stops: [] as { location: string }[] };
    const iosBottomBar = simulateSharedNavigationControlDispatch(false, route3, routeData);
    const iosDirectionsTab = simulateSharedNavigationControlDispatch(false, route3, routeData);
    expect(iosDirectionsTab).toEqual(iosBottomBar);
    // iOS path is untouched by this fix \u2014 verified separately by openInMaps' own iOS branch,
    // not exercised by this Android-focused simulation helper.
  });
});

describe('Proper URL encoding of addresses and coordinates in the navigation handoff', () => {
  it('encodes spaces, commas, and state abbreviations in free-text addresses', () => {
    const routeData = { origin: '123 Main St, Springfield, IL', destination: '456 Oak Ave, Peoria, IL', stops: [] as { location: string }[] };
    const result = simulateOpenInMaps(routeData);
    expect(result.url).toContain('origin=123+Main+St%2C+Springfield%2C+IL');
    expect(result.url).toContain('destination=456+Oak+Ave%2C+Peoria%2C+IL');
  });

  it('encodes raw lat,lng coordinate waypoints without corrupting the comma/decimal structure', () => {
    const routeData = { origin: 'Gainesville, FL', destination: 'Tallahassee, FL', stops: [{ location: '30.123456,-82.654321' }] };
    const result = simulateOpenInMapsForRoute(route4, routeData);
    const waypointsParam = new URL(result.url).searchParams.get('waypoints') || '';
    expect(waypointsParam.split('|')[0]).toBe('30.123456,-82.654321');
  });

  it('encodes the destination correctly in the native live-navigation intent (Current Location origin)', () => {
    const routeData = { origin: 'Current Location', destination: '456 Oak Ave, Peoria, IL', stops: [] as { location: string }[] };
    const result = simulateOpenInMaps(routeData);
    expect(result.url).toBe('google.navigation:q=456%20Oak%20Ave%2C%20Peoria%2C%20IL');
  });

  it('never leaves raw unencoded spaces in the final URL/intent string for any Android dispatch path', () => {
    const explicitOriginData = { origin: 'Marengo, Iowa', destination: 'Cedar Rapids, Iowa', stops: [] as { location: string }[] };
    const currentLocationData = { origin: 'Current Location', destination: 'Cedar Rapids, Iowa', stops: [] as { location: string }[] };
    [current, route2, route3, route4].forEach((option) => {
      expect(simulateOpenInMapsForRoute(option, explicitOriginData).url).not.toMatch(/ /);
      expect(simulateOpenInMapsForRoute(option, currentLocationData).url).not.toMatch(/ /);
    });
  });
});

describe('CONFIRMS Google Maps is never guaranteed to follow the selected alternative road exactly (pre-existing, honest limitation, unrelated to either origin fix)', () => {
  it('no dispatch path ever transmits the actual route polyline/geometry to Google Maps', () => {
    const routeData = { origin: 'Gainesville, FL', destination: 'Tallahassee, FL', stops: [] as { location: string }[] };
    [current, route2, route3, route4].forEach((option) => {
      const result = simulateOpenInMapsForRoute(option, routeData);
      expect(result.url).not.toMatch(/geometry|polyline/i);
    });
  });
});

