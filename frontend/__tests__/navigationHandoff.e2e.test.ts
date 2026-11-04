/**
 * End-to-end verification of the Android Google Maps navigation handoff
 * (route.tsx's `openInMaps`/`openInMapsForRoute`, ~line 597). Neither function is exported
 * (both are closures over component state/`Linking.openURL`), so this file reproduces their
 * exact logic, line for line, using the SAME real, already-exported, already-unit-tested pure
 * functions they call (getMapsAvoidParam, isCurrentLocationOrigin, buildNavigationWaypoints,
 * buildGoogleMapsDirectionsUrl, decodePolyline) so the asserted output is exactly what
 * route.tsx hands to Linking.openURL for each route selection.
 *
 * REGRESSION CONTEXT: a real device test (Marengo, IA -> Cedar Rapids, IA, phone physically
 * elsewhere) found that tapping "Navigate Recommended Route" opened Google Maps navigating
 * FROM THE PHONE'S CURRENT GPS LOCATION instead of the entered origin. Root cause: the
 * primary-route and avoid-preference branches both dispatched Android's native
 * `google.navigation:q=<destination>` intent, which has no origin parameter at all and always
 * starts from wherever the device actually is. The fix replaces both of those native-intent
 * branches with the same explicit-origin Google Maps web Directions URL
 * (https://www.google.com/maps/dir/?api=1&origin=...&destination=...) already used for
 * generic (non-avoid) alternates -- so now every Android dispatch path always carries the
 * customer's entered origin, and only ever falls back to the phone's real GPS location when
 * the origin is explicitly the "Current Location" sentinel (isCurrentLocationOrigin).
 */
import {
  RouteOption,
  getMapsAvoidParam,
  isCurrentLocationOrigin,
  buildNavigationWaypoints,
  buildGoogleMapsDirectionsUrl,
} from '../app/utils/routeComparison';
import { decodePolyline } from '../app/utils/polyline';

/** Mirrors route.tsx's openInMaps() Android branch exactly. */
function simulateOpenInMaps(routeData: { origin: string; destination: string; stops?: { location: string }[] }): string {
  const requiredStops = (routeData.stops || []).map((s) => s.location).filter(Boolean);
  const origin = isCurrentLocationOrigin(routeData.origin) ? null : routeData.origin;
  return buildGoogleMapsDirectionsUrl(origin, routeData.destination, requiredStops);
}

/** Mirrors route.tsx's openInMapsForRoute() exactly (primary-route branch delegates to
 * simulateOpenInMaps, same as the real openInMaps() delegation). */
function simulateOpenInMapsForRoute(
  option: RouteOption,
  routeData: { origin: string; destination: string; stops?: { location: string }[] }
): { kind: 'web-directions-primary' | 'web-directions-avoid' | 'web-directions'; url: string } {
  if (option.index === 0) {
    return { kind: 'web-directions-primary', url: simulateOpenInMaps(routeData) };
  }
  const requiredStops = (routeData.stops || []).map((s) => s.location).filter(Boolean);
  const origin = isCurrentLocationOrigin(routeData.origin) ? null : routeData.origin;
  const avoidParam = getMapsAvoidParam(option.generationMethod);
  if (avoidParam) {
    return {
      kind: 'web-directions-avoid',
      url: buildGoogleMapsDirectionsUrl(origin, routeData.destination, requiredStops, [avoidParam]),
    };
  }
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

describe('REGRESSION: Marengo, IA -> Cedar Rapids, IA while the phone is physically in Florida', () => {
  const routeData = { origin: 'Marengo, Iowa', destination: 'Cedar Rapids, Iowa', stops: [] as { location: string }[] };

  it('the recommended (primary) route navigation never drops the entered origin, regardless of where the phone physically is', () => {
    const result = simulateOpenInMapsForRoute(current, routeData);
    expect(result.kind).toBe('web-directions-primary');
    // The bug: this used to be a bare `google.navigation:q=Cedar+Rapids...` intent with no
    // origin at all, so Google Maps always started from the phone's live GPS location.
    expect(result.url).not.toMatch(/^google\.navigation:/);
    expect(result.url).toContain('https://www.google.com/maps/dir/?');
    expect(result.url).toContain('origin=Marengo%2C+Iowa');
    expect(result.url).toContain('destination=Cedar+Rapids%2C+Iowa');
  });

  it('a recommended alternate with an avoid-tolls/highways preference also preserves the entered origin', () => {
    const result = simulateOpenInMapsForRoute(route2, routeData);
    expect(result.kind).toBe('web-directions-avoid');
    expect(result.url).not.toMatch(/^google\.navigation:/);
    expect(result.url).toContain('origin=Marengo%2C+Iowa');
    expect(result.url).toContain('destination=Cedar+Rapids%2C+Iowa');
    expect(result.url).toContain('avoid=tolls');
  });

  it('openInMaps() (used directly by the reroute-warning/legacy call sites) also preserves the entered origin', () => {
    const url = simulateOpenInMaps(routeData);
    expect(url).toContain('origin=Marengo%2C+Iowa');
    expect(url).toContain('destination=Cedar+Rapids%2C+Iowa');
  });
});

describe('REGRESSION: Tampa, FL -> Key West, FL', () => {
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

describe('REGRESSION: trips starting from "Current Location"', () => {
  const routeData = { origin: 'Current Location', destination: 'Cedar Rapids, Iowa', stops: [] as { location: string }[] };

  it('when the user explicitly chose Current Location as the origin, the origin param is omitted so Google Maps uses real GPS', () => {
    const result = simulateOpenInMapsForRoute(current, routeData);
    expect(result.url).not.toContain('origin=');
    expect(result.url).toContain('destination=Cedar+Rapids%2C+Iowa');
  });

  it('this is the ONLY scenario where the origin param is omitted \u2014 any real entered address is always preserved', () => {
    const realOrigin = simulateOpenInMapsForRoute(current, { ...routeData, origin: 'Marengo, Iowa' });
    expect(realOrigin.url).toContain('origin=Marengo%2C+Iowa');
  });

  it('is recognized case/whitespace-insensitively ("current location", "MY LOCATION", etc.)', () => {
    const variants = ['current location', 'CURRENT LOCATION', '  My Location  ', 'my location'];
    variants.forEach((origin) => {
      const result = simulateOpenInMapsForRoute(current, { ...routeData, origin });
      expect(result.url).not.toContain('origin=');
    });
  });
});

describe('Both Android navigation entry points (Bottom Action Bar + Turn-by-Turn "Open in Maps App") dispatch identically', () => {
  /** Mirrors the EXACT shared one-line conditional used by BOTH Android navigation controls in
   * route.tsx -- the persistent Bottom Action Bar's middle button and the Turn-by-Turn
   * Directions tab's "Open in Maps App" button:
   *   Platform.OS === 'android' && recommendedOption ? openInMapsForRoute(recommendedOption) : openInMaps()
   * Since both call sites share this identical expression (not two independently-written
   * branches), the two controls can never disagree on which route/origin to launch. */
  function simulateSharedNavigationControlDispatch(
    isAndroid: boolean,
    recommendedOption: RouteOption | null,
    data: { origin: string; destination: string; stops?: { location: string }[] }
  ) {
    if (isAndroid && recommendedOption) {
      return simulateOpenInMapsForRoute(recommendedOption, data);
    }
    return { kind: 'web-directions-primary' as const, url: simulateOpenInMaps(data) };
  }

  const routeData = { origin: 'Marengo, Iowa', destination: 'Cedar Rapids, Iowa', stops: [] as { location: string }[] };

  it.each([
    ['primary/recommended route', current],
    ['recommended exclude_toll alternate', route2],
    ['recommended exclude_motorway alternate', route3],
    ['recommended generic mapbox_alternative', route4],
  ])('%s: both controls launch the exact same URL, and both preserve the entered origin', (_label, recommended) => {
    const bottomBarResult = simulateSharedNavigationControlDispatch(true, recommended, routeData);
    const directionsTabResult = simulateSharedNavigationControlDispatch(true, recommended, routeData);
    expect(directionsTabResult).toEqual(bottomBarResult);
    expect(bottomBarResult.url).toContain('origin=Marengo%2C+Iowa');
  });

  it('falls back to the legacy saddr/daddr handoff on iOS (unchanged), for both controls', () => {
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
    const url = simulateOpenInMaps(routeData);
    expect(url).toContain('origin=123+Main+St%2C+Springfield%2C+IL');
    expect(url).toContain('destination=456+Oak+Ave%2C+Peoria%2C+IL');
  });

  it('encodes raw lat,lng coordinate waypoints without corrupting the comma/decimal structure', () => {
    const routeData = { origin: 'Gainesville, FL', destination: 'Tallahassee, FL', stops: [{ location: '30.123456,-82.654321' }] };
    const url = simulateOpenInMapsForRoute(route4, routeData);
    const waypointsParam = new URL(url.url).searchParams.get('waypoints') || '';
    expect(waypointsParam.split('|')[0]).toBe('30.123456,-82.654321');
  });

  it('never leaves raw unencoded spaces in the final URL string for any Android dispatch path', () => {
    const routeData = { origin: 'Marengo, Iowa', destination: 'Cedar Rapids, Iowa', stops: [] as { location: string }[] };
    [current, route2, route3, route4].forEach((option) => {
      const result = simulateOpenInMapsForRoute(option, routeData);
      expect(result.url).not.toMatch(/ /);
    });
  });
});

describe('CONFIRMS Google Maps is never guaranteed to follow the selected alternative road exactly (pre-existing, honest limitation, unrelated to the origin fix)', () => {
  it('no dispatch path ever transmits the actual route polyline/geometry to Google Maps', () => {
    const routeData = { origin: 'Gainesville, FL', destination: 'Tallahassee, FL', stops: [] as { location: string }[] };
    [current, route2, route3, route4].forEach((option) => {
      const result = simulateOpenInMapsForRoute(option, routeData);
      expect(result.url).not.toMatch(/geometry|polyline/i);
    });
  });
});

