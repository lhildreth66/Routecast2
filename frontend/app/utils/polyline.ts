/**
 * Decodes a Google/Mapbox-style encoded polyline string into [lat, lon] pairs.
 * Precision must match how the string was encoded (Mapbox prod uses 6, demo/test
 * fixtures use 5 — see backend POLYLINE_PRECISION in backend/server.py).
 * Never throws: malformed/non-string input safely returns an empty array instead
 * of crashing the Compare Routes screen.
 */
export function decodePolyline(encoded: unknown, precision: number = 6): [number, number][] {
  if (typeof encoded !== 'string' || encoded.length === 0) return [];

  try {
    const factor = Math.pow(10, precision);
    const coordinates: [number, number][] = [];
    let index = 0;
    let lat = 0;
    let lon = 0;

    while (index < encoded.length) {
      let result = 1;
      let shift = 0;
      let b: number;
      do {
        b = encoded.charCodeAt(index++) - 63 - 1;
        result += b << shift;
        shift += 5;
      } while (b >= 0x1f);
      lat += result & 1 ? ~(result >> 1) : result >> 1;

      result = 1;
      shift = 0;
      do {
        b = encoded.charCodeAt(index++) - 63 - 1;
        result += b << shift;
        shift += 5;
      } while (b >= 0x1f);
      lon += result & 1 ? ~(result >> 1) : result >> 1;

      if (!Number.isFinite(lat) || !Number.isFinite(lon)) break;
      coordinates.push([lat / factor, lon / factor]);
    }

    return coordinates;
  } catch {
    return [];
  }
}
