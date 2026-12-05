/**
 * Builds the URL that hands a trip to a maps app. Pure and platform-parameterised so every
 * branch (Android/iOS, Current Location origin, required stops, avoid-tolls/highways alternates)
 * is unit-tested directly instead of through route.tsx.
 *
 * Rules that must never regress:
 *  - A manually entered origin is always passed explicitly (never replaced by GPS).
 *  - Required user-entered stops are never dropped. The native `google.navigation:` intent has no
 *    waypoint support, so it is used only when there are no stops; otherwise the Directions URL
 *    (origin omitted for Current Location, so Google Maps uses live GPS) carries them.
 *  - iOS keeps Apple Maps for the primary route; a non-primary recommended route opens Google
 *    Maps' universal link, because Apple Maps cannot carry route-shaping waypoints.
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

export function resolveNavigationUrl(os: string, trip: HandoffTrip, option?: RouteOption | null): string {
  const { origin, destination, requiredStops } = trip;
  const fromCurrentLocation = isCurrentLocationOrigin(origin);
  const explicitOrigin = fromCurrentLocation ? null : origin;
  const isAlternate = !!option && option.index !== 0;

  if (!isAlternate) {
    if (os === 'android') {
      if (fromCurrentLocation && requiredStops.length === 0) return buildNativeNavigationIntent(destination);
      return buildGoogleMapsDirectionsUrl(explicitOrigin, destination, requiredStops);
    }
    if (os === 'ios') {
      return `maps://app?saddr=${encodeURIComponent(origin)}&daddr=${encodeURIComponent(destination)}`;
    }
    return `https://www.google.com/maps/dir/${encodeURIComponent(origin)}/${encodeURIComponent(destination)}`;
  }

  const avoid = getMapsAvoidParam(option!.generationMethod);
  if (avoid) {
    if (os === 'android' && fromCurrentLocation && requiredStops.length === 0) {
      return buildNativeNavigationIntent(destination, avoid);
    }
    return buildGoogleMapsDirectionsUrl(explicitOrigin, destination, requiredStops, [avoid]);
  }
  // Generic alternate: bias Google Maps toward the selected road with up to 3 shaping waypoints,
  // required stops first. Google still computes its own path through them.
  const waypoints = buildNavigationWaypoints(requiredStops, decodePolyline(option!.routeGeometry));
  return buildGoogleMapsDirectionsUrl(explicitOrigin, destination, waypoints);
}
