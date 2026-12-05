/**
 * Focused tests for the Android-only "Use My Current Location" origin-selection logic
 * (frontend/app/index.tsx's handleGetWeather / useCurrentLocationForOrigin). index.tsx itself
 * is too large to render in this test environment (same jest-expo-preset constraint noted
 * elsewhere in this project), so these pure helpers — extracted specifically for testability —
 * are exercised directly, exactly as index.tsx calls them.
 *
 * Covers the four scenarios requested:
 *  1. Current Location -> destination (real GPS coords sent to backend; sentinel restored after).
 *  2. Manually entered origin -> destination (always preserved, untouched).
 *  3. Permission denied / GPS unavailable (no coords captured -> hasUsableOrigin blocks submit,
 *     with a clear error rather than silently substituting any other location).
 *  4. Round-trips correctly into route.tsx's existing isCurrentLocationOrigin check, so both
 *     Android navigation buttons (already proven identical in navigationHandoff.e2e.test.ts)
 *     correctly recognize a Current Location trip end-to-end.
 */
import { buildRoutingOrigin, hasUsableOrigin, applyCurrentLocationSentinel, OriginCoords } from '../app/utils/originSelection';
import { isCurrentLocationOrigin } from '../app/utils/routeComparison';

const MARENGO_COORDS: OriginCoords = { lat: 41.8008, lon: -92.0657 };

describe('Scenario 1: Current Location -> destination', () => {
  it('buildRoutingOrigin sends the real GPS coordinates to the backend, not the literal sentinel text', () => {
    const requestOrigin = buildRoutingOrigin('Current Location', true, MARENGO_COORDS);
    expect(requestOrigin).toBe('41.8008,-92.0657');
    expect(requestOrigin).not.toBe('Current Location');
  });

  it('applyCurrentLocationSentinel restores the literal "Current Location" text on the routeData returned from the backend', () => {
    // The backend only ever echoes back the coordinates it was given for routing.
    const backendResponse = { origin: '41.8008,-92.0657', destination: 'Cedar Rapids, Iowa' };
    const result = applyCurrentLocationSentinel(backendResponse, true);
    expect(result.origin).toBe('Current Location');
    expect(result.destination).toBe('Cedar Rapids, Iowa');
  });

  it('the restored sentinel is recognized by route.tsx\'s existing isCurrentLocationOrigin check, end to end', () => {
    const backendResponse = { origin: '41.8008,-92.0657', destination: 'Cedar Rapids, Iowa' };
    const finalRouteData = applyCurrentLocationSentinel(backendResponse, true);
    expect(isCurrentLocationOrigin(finalRouteData.origin)).toBe(true);
  });

  it('hasUsableOrigin allows submission once real coordinates have been captured', () => {
    expect(hasUsableOrigin('Current Location', true, MARENGO_COORDS)).toBe(true);
  });
});

describe('Scenario 2: manually entered origin -> destination', () => {
  it('buildRoutingOrigin preserves the manually entered address exactly, trimmed', () => {
    expect(buildRoutingOrigin('  Marengo, Iowa  ', false, null)).toBe('Marengo, Iowa');
  });

  it('applyCurrentLocationSentinel never alters a manually entered trip\'s routeData', () => {
    const backendResponse = { origin: 'Marengo, Iowa', destination: 'Cedar Rapids, Iowa' };
    const result = applyCurrentLocationSentinel(backendResponse, false);
    expect(result).toEqual(backendResponse);
  });

  it('...and the value is never mistaken for a Current Location sentinel downstream', () => {
    const backendResponse = { origin: 'Marengo, Iowa', destination: 'Cedar Rapids, Iowa' };
    const result = applyCurrentLocationSentinel(backendResponse, false);
    expect(isCurrentLocationOrigin(result.origin)).toBe(false);
  });

  it('this holds even for an address that happens to equal the device\'s real current location \u2014 only the explicit flag, never GPS comparison, decides this', () => {
    const requestOrigin = buildRoutingOrigin('123 Main St, Cedar Rapids, Iowa', false, MARENGO_COORDS);
    expect(requestOrigin).toBe('123 Main St, Cedar Rapids, Iowa');
  });

  it('hasUsableOrigin allows submission for any non-empty manually entered address', () => {
    expect(hasUsableOrigin('Marengo, Iowa', false, null)).toBe(true);
    expect(hasUsableOrigin('Tampa, FL', false, null)).toBe(true);
  });
});

describe('Scenario 3: location permission denied / GPS unavailable', () => {
  it('hasUsableOrigin blocks submission when Current Location was selected but no coordinates ever arrived', () => {
    expect(hasUsableOrigin('Current Location', true, null)).toBe(false);
  });

  it('buildRoutingOrigin never silently substitutes another location when coordinates are missing \u2014 falls back to whatever literal text is present, never a guessed address', () => {
    // index.tsx's hasUsableOrigin guard is checked BEFORE this is ever called in the denied
    // case, but this proves the fallback itself never fabricates a location either.
    const requestOrigin = buildRoutingOrigin('Current Location', true, null);
    expect(requestOrigin).toBe('Current Location'); // not geocodable, but also not a silent swap
  });

  it('an empty manually entered origin is also correctly treated as unusable', () => {
    expect(hasUsableOrigin('   ', false, null)).toBe(false);
  });
});

describe('Scenario 4: both Android navigation buttons recognize a Current Location trip identically', () => {
  // navigationHandoff.e2e.test.ts already proves both Android entry points (Bottom Action Bar
  // + Turn-by-Turn "Open in Maps App") dispatch identically for any given routeData.origin.
  // This test proves the NEW index.tsx piece feeds them the correct sentinel in the first
  // place, closing the loop end to end: GPS capture -> backend round-trip -> sentinel restore
  // -> isCurrentLocationOrigin (shared by both buttons).
  it('a Current Location trip\'s final routeData.origin is recognized as Current Location for navigation purposes', () => {
    const requestOrigin = buildRoutingOrigin('Current Location', true, MARENGO_COORDS);
    const backendResponse = { origin: requestOrigin, destination: 'Cedar Rapids, Iowa' };
    const finalRouteData = applyCurrentLocationSentinel(backendResponse, true);
    expect(isCurrentLocationOrigin(finalRouteData.origin)).toBe(true);
  });

  it('a manually entered trip\'s final routeData.origin is never recognized as Current Location', () => {
    const requestOrigin = buildRoutingOrigin('Tampa, FL', false, null);
    const backendResponse = { origin: requestOrigin, destination: 'Key West, FL' };
    const finalRouteData = applyCurrentLocationSentinel(backendResponse, false);
    expect(isCurrentLocationOrigin(finalRouteData.origin)).toBe(false);
    expect(finalRouteData.origin).toBe('Tampa, FL');
  });
});


import {
  CURRENT_LOCATION_LABEL,
  applyDestinationLabel,
  bothEndsAreCurrentLocation,
  buildRoutingDestination,
  displayDestination,
  hasUsableDestination,
} from '../app/utils/originSelection';

describe('Use My Current Location as the destination', () => {
  const coords = { lat: 27.9506, lon: -82.4572 };

  it('routes and navigates to the real GPS coordinates', () => {
    expect(buildRoutingDestination('Current Location', true, coords)).toBe('27.9506,-82.4572');
    expect(buildRoutingDestination('  Key West, FL ', false, null)).toBe('Key West, FL');
  });

  it('is unusable until GPS coordinates actually arrive, but a typed address is always usable', () => {
    expect(hasUsableDestination('Current Location', true, null)).toBe(false);
    expect(hasUsableDestination('Current Location', true, coords)).toBe(true);
    expect(hasUsableDestination('Key West, FL', false, null)).toBe(true);
    expect(hasUsableDestination('   ', false, null)).toBe(false);
  });

  it('keeps destination as coordinates for navigation but displays "Current Location"', () => {
    const data = applyDestinationLabel({ destination: '27.9506,-82.4572' }, true);
    expect(data.destination).toBe('27.9506,-82.4572');
    expect(displayDestination(data)).toBe(CURRENT_LOCATION_LABEL);
    const typed = applyDestinationLabel({ destination: 'Key West, FL' }, false);
    expect(displayDestination(typed)).toBe('Key West, FL');
    expect(displayDestination(null)).toBe('');
  });

  it('rejects a trip whose origin and destination are both the device location', () => {
    expect(bothEndsAreCurrentLocation(true, true)).toBe(true);
    expect(bothEndsAreCurrentLocation(true, false)).toBe(false);
    expect(bothEndsAreCurrentLocation(false, true)).toBe(false);
  });
});
