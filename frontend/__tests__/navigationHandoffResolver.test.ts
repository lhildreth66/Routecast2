import { resolveNavigationUrl } from '../app/utils/navigationHandoff';
import { RouteOption } from '../app/utils/routeComparison';

// Google's documented sample polyline: (38.5,-120.2) -> (40.7,-120.95) -> (43.252,-126.453)
const POLY = '_p~iF~ps|U_ulLnnqC_mqNvxq`@';

function option(index: number, generationMethod: string): RouteOption {
  return {
    index, label: `Route ${index + 1}`, routeGeometry: POLY, distanceMiles: 100, durationMinutes: 120,
    addedDistanceMiles: index === 0 ? null : 5, addedDurationMinutes: index === 0 ? null : 7,
    risk: null, badge: 'none' as any, generationMethod: index === 0 ? 'primary' : generationMethod,
  };
}

const manual = { origin: 'Tampa, FL', destination: 'Key West, FL', requiredStops: [] as string[] };
const current = { origin: 'Current Location', destination: 'Key West, FL', requiredStops: [] as string[] };
const currentWithStop = { ...current, requiredStops: ['Miami, FL'] };
const q = (url: string) => new URL(url).searchParams;

describe('Android primary route', () => {
  it('Current Location with no stops launches LIVE navigation via the native intent', () => {
    expect(resolveNavigationUrl('android', current, option(0, 'primary'))).toBe('google.navigation:q=Key%20West%2C%20FL');
    expect(resolveNavigationUrl('android', current)).toBe('google.navigation:q=Key%20West%2C%20FL');
  });

  it('Current Location WITH required stops keeps the stops (no destination-only intent) and omits origin so GPS is used', () => {
    const url = resolveNavigationUrl('android', currentWithStop, option(0, 'primary'));
    expect(url.startsWith('https://www.google.com/maps/dir/')).toBe(true);
    expect(q(url).get('waypoints')).toBe('Miami, FL');
    expect(q(url).has('origin')).toBe(false);
    expect(q(url).get('destination')).toBe('Key West, FL');
  });

  it('a manually entered origin is always passed explicitly, with its stops', () => {
    const url = resolveNavigationUrl('android', { ...manual, requiredStops: ['Naples, FL'] });
    expect(q(url).get('origin')).toBe('Tampa, FL');
    expect(q(url).get('waypoints')).toBe('Naples, FL');
  });
});

describe('Android alternate routes', () => {
  it('avoid-tolls + Current Location + no stops uses the native intent with the avoid flag', () => {
    expect(resolveNavigationUrl('android', current, option(1, 'exclude_toll'))).toBe('google.navigation:q=Key%20West%2C%20FL&avoid=tolls');
  });

  it('avoid-highways + Current Location + stops uses the Directions URL and keeps the stops', () => {
    const url = resolveNavigationUrl('android', currentWithStop, option(2, 'exclude_motorway'));
    expect(q(url).get('avoid')).toBe('highways');
    expect(q(url).get('waypoints')).toBe('Miami, FL');
    expect(q(url).has('origin')).toBe(false);
  });

  it('a generic alternate puts required stops first and fills the rest with shaping waypoints (max 3)', () => {
    const url = resolveNavigationUrl('android', { ...manual, requiredStops: ['Naples, FL'] }, option(1, 'alternative'));
    const wps = q(url).get('waypoints')!.split('|');
    expect(wps[0]).toBe('Naples, FL');
    expect(wps.length).toBeLessThanOrEqual(3);
    expect(q(url).get('origin')).toBe('Tampa, FL');
  });
});

describe('iOS', () => {
  it('keeps Apple Maps for the primary route, unchanged', () => {
    expect(resolveNavigationUrl('ios', manual, option(0, 'primary'))).toBe(
      'maps://app?saddr=Tampa%2C%20FL&daddr=Key%20West%2C%20FL',
    );
    expect(resolveNavigationUrl('ios', current)).toBe('maps://app?saddr=Current%20Location&daddr=Key%20West%2C%20FL');
  });

  it('opens a non-primary recommended route in Google Maps (universal link) with its waypoints, never the Android intent', () => {
    const url = resolveNavigationUrl('ios', current, option(1, 'alternative'));
    expect(url.startsWith('https://www.google.com/maps/dir/')).toBe(true);
    expect(url.startsWith('google.navigation:')).toBe(false);
    expect(q(url).has('origin')).toBe(false);
    expect(q(url).get('waypoints')!.length).toBeGreaterThan(0);
  });

  it('honours avoid preferences on iOS alternates without using the native intent', () => {
    const url = resolveNavigationUrl('ios', current, option(1, 'exclude_toll'));
    expect(q(url).get('avoid')).toBe('tolls');
    expect(url.startsWith('https://www.google.com/maps/dir/')).toBe(true);
  });
});

describe('web fallback', () => {
  it('uses the plain Google Maps dir URL', () => {
    expect(resolveNavigationUrl('web', manual)).toBe('https://www.google.com/maps/dir/Tampa%2C%20FL/Key%20West%2C%20FL');
  });
});

describe('coordinate destination (Use My Current Location as destination)', () => {
  it('passes the real coordinates through to the maps app', () => {
    const trip = { origin: 'Tampa, FL', destination: '27.9506,-82.4572', requiredStops: [] as string[] };
    expect(q(resolveNavigationUrl('android', trip)).get('destination')).toBe('27.9506,-82.4572');
    expect(resolveNavigationUrl('ios', trip)).toContain('daddr=27.9506%2C-82.4572');
  });
});
