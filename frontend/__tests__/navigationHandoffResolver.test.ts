import {
  APPLE_MAPS_SCHEME,
  openFirstAvailable,
  openedApproximateFallback,
  resolveNavigationUrls,
} from '../app/utils/navigationHandoff';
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
const isGoogleWeb = (url: string) => url.startsWith('https://www.google.com/maps/dir/');

describe('Google Maps is first choice for every trip on both platforms', () => {
  const cases: [string, any, RouteOption | null][] = [
    ['android primary manual', manual, option(0, 'primary')],
    ['android primary current', current, option(0, 'primary')],
    ['android recommended alternate', manual, option(1, 'alternative')],
    ['android avoid-tolls alternate', current, option(1, 'exclude_toll')],
  ];
  it.each(cases)('Android: %s opens Google Maps (native intent or Google link), never Apple Maps', (_n, trip, opt) => {
    const urls = resolveNavigationUrls('android', trip, opt);
    expect(urls[0].startsWith('google.navigation:') || isGoogleWeb(urls[0])).toBe(true);
    expect(urls.some((u) => u.startsWith(APPLE_MAPS_SCHEME))).toBe(false);
  });

  it.each([
    ['primary manual', manual, option(0, 'primary')],
    ['primary current', current, option(0, 'primary')],
    ['recommended alternate', current, option(1, 'alternative')],
    ['avoid-highways alternate', manual, option(2, 'exclude_motorway')],
  ] as [string, any, RouteOption][])('iPhone: %s opens Google Maps first', (_n, trip, opt) => {
    const urls = resolveNavigationUrls('ios', trip, opt);
    expect(isGoogleWeb(urls[0])).toBe(true);
    expect(urls[0].startsWith('google.navigation:')).toBe(false);
  });
});

describe('Android', () => {
  it('Current Location with no stops: live native intent, then the Google link, then any maps app', () => {
    const urls = resolveNavigationUrls('android', current, option(0, 'primary'));
    expect(urls[0]).toBe('google.navigation:q=Key%20West%2C%20FL');
    expect(isGoogleWeb(urls[1])).toBe(true);
    expect(urls[2]).toBe('geo:0,0?q=Key%20West%2C%20FL');
  });

  it('Current Location WITH stops keeps them (no destination-only intent) and requests live navigation', () => {
    const urls = resolveNavigationUrls('android', currentWithStop, option(0, 'primary'));
    expect(urls[0].startsWith('google.navigation:')).toBe(false);
    expect(q(urls[0]).get('waypoints')).toBe('Miami, FL');
    expect(q(urls[0]).has('origin')).toBe(false);
    expect(q(urls[0]).get('dir_action')).toBe('navigate');
  });

  it('a manually entered origin is passed explicitly, with its stops, as a preview (never navigate)', () => {
    const urls = resolveNavigationUrls('android', { ...manual, requiredStops: ['Naples, FL'] });
    expect(q(urls[0]).get('origin')).toBe('Tampa, FL');
    expect(q(urls[0]).get('waypoints')).toBe('Naples, FL');
    expect(q(urls[0]).has('dir_action')).toBe(false);
  });

  it('avoid-tolls + Current Location + no stops uses the native intent with the avoid flag', () => {
    expect(resolveNavigationUrls('android', current, option(1, 'exclude_toll'))[0]).toBe('google.navigation:q=Key%20West%2C%20FL&avoid=tolls');
  });

  it('avoid-highways + Current Location + stops uses the Google link and keeps the stops', () => {
    const [url] = resolveNavigationUrls('android', currentWithStop, option(2, 'exclude_motorway'));
    expect(q(url).get('avoid')).toBe('highways');
    expect(q(url).get('waypoints')).toBe('Miami, FL');
  });

  it('a generic alternate puts required stops first and shapes with at most 3 waypoints in total', () => {
    const [url] = resolveNavigationUrls('android', { ...manual, requiredStops: ['Naples, FL'] }, option(1, 'alternative'));
    const wps = q(url).get('waypoints')!.split('|');
    expect(wps[0]).toBe('Naples, FL');
    expect(wps.length).toBeLessThanOrEqual(3);
    expect(q(url).get('origin')).toBe('Tampa, FL');
  });

  it('the native intent is never offered for a generic alternate (it cannot carry waypoints)', () => {
    expect(resolveNavigationUrls('android', current, option(1, 'alternative')).some((u) => u.startsWith('google.navigation:'))).toBe(false);
  });
});

describe('iPhone', () => {
  it('primary route: Google Maps link first (live turn-by-turn from Current Location), Apple Maps last', () => {
    const urls = resolveNavigationUrls('ios', current, option(0, 'primary'));
    expect(q(urls[0]).get('dir_action')).toBe('navigate');
    expect(q(urls[0]).has('origin')).toBe(false);
    expect(urls[urls.length - 1]).toBe('maps://app?saddr=Current%20Location&daddr=Key%20West%2C%20FL');
  });

  it('manual origin is explicit and a preview, with stops carried as waypoints', () => {
    const [url] = resolveNavigationUrls('ios', { ...manual, requiredStops: ['Naples, FL'] }, option(0, 'primary'));
    expect(q(url).get('origin')).toBe('Tampa, FL');
    expect(q(url).get('waypoints')).toBe('Naples, FL');
    expect(q(url).has('dir_action')).toBe(false);
  });

  it('recommended alternate carries its shaping waypoints into Google Maps', () => {
    const [url] = resolveNavigationUrls('ios', current, option(1, 'alternative'));
    expect(q(url).get('waypoints')!.length).toBeGreaterThan(0);
  });

  it('honours avoid preferences', () => {
    expect(q(resolveNavigationUrls('ios', current, option(1, 'exclude_toll'))[0]).get('avoid')).toBe('tolls');
  });
});

describe('fallback behaviour', () => {
  it('tries each candidate in order until one opens', async () => {
    const tried: string[] = [];
    const opened = await openFirstAvailable(['a://', 'b://', 'c://'], async (u) => {
      tried.push(u);
      if (u !== 'c://') throw new Error('not handled');
    });
    expect(opened).toBe('c://');
    expect(tried).toEqual(['a://', 'b://', 'c://']);
  });

  it('stops at the first success and reports null when nothing opens', async () => {
    const open = jest.fn().mockResolvedValue(undefined);
    expect(await openFirstAvailable(['a://', 'b://'], open)).toBe('a://');
    expect(open).toHaveBeenCalledTimes(1);
    expect(await openFirstAvailable(['a://'], async () => { throw new Error('x'); })).toBeNull();
  });

  it('Android with no Google Maps intent handler falls through to the Google link, then geo:', async () => {
    const urls = resolveNavigationUrls('android', current, option(0, 'primary'));
    const opened = await openFirstAvailable(urls, async (u) => {
      if (u.startsWith('google.navigation:') || isGoogleWeb(u)) throw new Error('no handler');
    });
    expect(opened).toBe('geo:0,0?q=Key%20West%2C%20FL');
  });

  it('warns only when Apple Maps is used for a recommended alternate (its waypoints are lost)', () => {
    expect(openedApproximateFallback('maps://app?x', option(1, 'alternative'))).toBe(true);
    expect(openedApproximateFallback('maps://app?x', option(0, 'primary'))).toBe(false);
    expect(openedApproximateFallback('maps://app?x', null)).toBe(false);
    expect(openedApproximateFallback('https://www.google.com/maps/dir/?x', option(1, 'alternative'))).toBe(false);
    expect(openedApproximateFallback(null, option(1, 'alternative'))).toBe(false);
  });
});

describe('web and coordinate destinations', () => {
  it('web uses the Google Maps link', () => {
    expect(isGoogleWeb(resolveNavigationUrls('web', manual)[0])).toBe(true);
  });

  it('a Current Location destination is passed through as real coordinates on both platforms', () => {
    const trip = { origin: 'Tampa, FL', destination: '27.9506,-82.4572', requiredStops: [] as string[] };
    expect(q(resolveNavigationUrls('android', trip)[0]).get('destination')).toBe('27.9506,-82.4572');
    expect(q(resolveNavigationUrls('ios', trip)[0]).get('destination')).toBe('27.9506,-82.4572');
  });
});
