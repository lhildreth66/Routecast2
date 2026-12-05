/**
 * Builds the ordered list of URLs that hand a trip to a maps app, Google Maps first on every
 * platform, then tries them until one opens. Pure and platform-parameterised so every branch is
 * unit-tested directly instead of through route.tsx.
 *
 * Rules that must never regress:
 *  - A manually entered origin is always passed explicitly (never replaced by GPS) and opens as a
 *    preview. Turn-by-turn is requested (dir_action=navigate) ONLY when the origin is Current Location
 *    and therefore omitted.
 *  - Required user-entered stops are never dropped. The Android `google.navigation:` intent has no
 *    waypoint support, so it is offered only when there are no stops.
 *  - Google Maps is the primary choice for the primary AND the recommended route on both platforms.
 *    Android falls back to any maps app (geo:). iPhone falls back to Google Maps in the browser
 *    (the universal link opens the app when installed), then to Apple Maps.
 */
import {
  RouteOption,
  buildGoogleMapsDirectionsUrl,
  buildNativeNavigationIntent,
  buildNavigationWaypoints,
  decodePolyline,
  getMapsAvoidParam,
  isCurrentLocationOrigin,
} from './routeComparison';

export interface HandoffTrip {
  origin: string;
  destination: string;
  /** Required user-entered stops, in trip order. */
  requiredStops: string[];
}

export const APPLE_MAPS_SCHEME = 'maps://';

/** Candidate URLs in preference order; open the first one the device accepts. */
export function resolveNavigationUrls(os: string, trip: HandoffTrip, option?: RouteOption | null): string[] {
  const { origin, destination, requiredStops } = trip;
  const fromCurrentLocation = isCurrentLocationOrigin(origin);
  const explicitOrigin = fromCurrentLocation ? null : origin;
  const isAlternate = !!option && option.index !== 0;
  const avoid = isAlternate ? getMapsAvoidParam(option!.generationMethod) : null;

  // Stops are required stops for the primary route and for avoid-style alternates; a generic
  // alternate additionally gets up to 3 shaping waypoints (required stops first) that bias
  // Google Maps toward the recommended road. Google still computes its own path through them.
  const waypoints =
    isAlternate && !avoid ? buildNavigationWaypoints(requiredStops, decodePolyline(option!.routeGeometry)) : requiredStops;

  const googleUrl = buildGoogleMapsDirectionsUrl(
    explicitOrigin,
    destination,
    waypoints,
    avoid ? [avoid] : [],
    fromCurrentLocation, // live turn-by-turn only when the start is the device's own position
  );

  if (os === 'android') {
    const urls: string[] = [];
    if (fromCurrentLocation && requiredStops.length === 0 && (!isAlternate || avoid)) {
      urls.push(buildNativeNavigationIntent(destination, avoid ?? undefined));
    }
    urls.push(googleUrl, `geo:0,0?q=${encodeURIComponent(destination)}`);
    return urls;
  }

  if (os === 'ios') {
    return [
      googleUrl,
      `${APPLE_MAPS_SCHEME}app?saddr=${encodeURIComponent(origin)}&daddr=${encodeURIComponent(destination)}`,
    ];
  }

  return [googleUrl];
}

/** Opens the first URL the device accepts. Returns the URL that opened, or null when none did. */
export async function openFirstAvailable(urls: string[], open: (url: string) => Promise<unknown>): Promise<string | null> {
  for (const url of urls) {
    try {
      await open(url);
      return url;
    } catch {
      // Not installed / not handled: try the next, more generic choice.
    }
  }
  return null;
}

/** True when the trip ended up in Apple Maps for a route whose waypoints Apple Maps cannot carry. */
export function openedApproximateFallback(openedUrl: string | null, option?: RouteOption | null): boolean {
  return !!openedUrl && openedUrl.startsWith(APPLE_MAPS_SCHEME) && !!option && option.index !== 0;
}
