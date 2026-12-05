export interface OriginCoords {
  lat: number;
  lon: number;
}

/** Builds the actual string sent to the backend for routing/geocoding. A Current Location
 * origin must send real GPS coordinates — sending the literal "Current Location" text would
 * fail to geocode, since the backend only ever echoes back whatever origin string it receives. */
export function buildRoutingOrigin(
  origin: string,
  originIsCurrentLocation: boolean,
  originCoords: OriginCoords | null
): string {
  if (originIsCurrentLocation && originCoords) {
    return `${originCoords.lat},${originCoords.lon}`;
  }
  return origin.trim();
}

/** True only when there is an actually-usable origin to route from — false for a Current
 * Location selection whose GPS coordinates never arrived (permission denied, GPS unavailable,
 * etc.), so the caller can show a clear error instead of silently sending a bad/empty origin. */
export function hasUsableOrigin(
  origin: string,
  originIsCurrentLocation: boolean,
  originCoords: OriginCoords | null
): boolean {
  if (originIsCurrentLocation) return !!originCoords;
  return origin.trim().length > 0;
}

/** Restores the literal "Current Location" sentinel on the routeData handed to route.tsx —
 * the backend only ever echoes back the raw coordinates it was given for routing, but the
 * Current-Location navigation handoff (route.tsx's isCurrentLocationOrigin) needs this exact
 * literal string, not a lat/lng pair, to recognize the trip and launch live navigation. */
export function applyCurrentLocationSentinel<T extends { origin?: string }>(
  routeData: T,
  originIsCurrentLocation: boolean
): T {
  if (!originIsCurrentLocation) return routeData;
  return { ...routeData, origin: 'Current Location' };
}

// ── Destination: "Use My Current Location" ─────────────────────────────────────────────────
// Unlike an origin (where Maps can read live GPS itself), a destination must stay a concrete
// coordinate pair for routing AND for the Maps handoff, so only its display label is friendly.

/** Label shown instead of raw coordinates when the destination was picked with current location. */
export const CURRENT_LOCATION_LABEL = 'Current Location';

/** The string sent to the backend/Maps for a destination: real GPS coordinates when picked from GPS. */
export function buildRoutingDestination(
  destination: string,
  destinationIsCurrentLocation: boolean,
  destinationCoords: OriginCoords | null
): string {
  if (destinationIsCurrentLocation && destinationCoords) {
    return `${destinationCoords.lat},${destinationCoords.lon}`;
  }
  return destination.trim();
}

export function hasUsableDestination(
  destination: string,
  destinationIsCurrentLocation: boolean,
  destinationCoords: OriginCoords | null
): boolean {
  if (destinationIsCurrentLocation) return !!destinationCoords;
  return destination.trim().length > 0;
}

/** Keeps `destination` as coordinates (needed for navigation) and records a friendly display label. */
export function applyDestinationLabel<T extends { destination?: string; destination_label?: string }>(
  routeData: T,
  destinationIsCurrentLocation: boolean
): T {
  if (!destinationIsCurrentLocation) return routeData;
  return { ...routeData, destination_label: CURRENT_LOCATION_LABEL };
}

/** What to show/speak/share for a trip's destination. */
export function displayDestination(routeData: { destination?: string; destination_label?: string } | null | undefined): string {
  return routeData?.destination_label || routeData?.destination || '';
}

/** A trip cannot start and end at "the device's current location" — that is not a route. */
export function bothEndsAreCurrentLocation(originIsCurrentLocation: boolean, destinationIsCurrentLocation: boolean): boolean {
  return originIsCurrentLocation && destinationIsCurrentLocation;
}
