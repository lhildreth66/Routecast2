// Android Dump Station Finder: honest display of what the data provider actually knows,
// radius validation, and search outcomes that never present a failed or partial search
// as proof that no dump stations exist.

export const RADIUS_LIMITS = { min: 1, max: 150 } as const;
export const SEARCH_TIMEOUT_MS = 30000;
/** Production returns at most this many stations, nearest first, without saying it cut the list. */
export const SERVER_RESULT_CAP = 20;

export const NOT_VERIFIED = 'Not verified';

/** Whole miles 1–150, exactly as typed. Never rounded, truncated or clamped. */
export function parseRadius(text: string): { ok: true; miles: number } | { ok: false; message: string } {
  const t = (text || '').trim();
  if (!/^\d+$/.test(t)) return { ok: false, message: 'Enter the search radius in whole miles, from 1 to 150.' };
  const miles = Number(t);
  if (miles < RADIUS_LIMITS.min || miles > RADIUS_LIMITS.max) {
    return { ok: false, message: 'Enter a search radius from 1 to 150 miles.' };
  }
  return { ok: true, miles };
}

// Values the current backend substitutes when the map data says nothing.
const INVENTED_COST = '$5-10 (typical)';
const AMBIGUOUS_HOURS = 'Open 24 hours'; // sent both for a real 24/7 tag and for missing hours
const DEFAULT_TYPE = 'Standalone';       // sent when no type could be determined

export type StationView = {
  type: string;
  cost: string;
  hours: string;
  water: string;
  showWaterBadge: boolean;
  showFreeBadge: boolean;
};

const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

/** What the card may show. Verified values pass through; invented or ambiguous ones read "Not verified". */
export function stationView(s: Record<string, unknown>): StationView {
  const free = s.is_free === true;
  const cost = text(s.cost);
  const hours = text(s.hours);
  const type = text(s.type);
  return {
    type: !type || type === DEFAULT_TYPE ? 'Type not verified' : type,
    cost: free ? 'Free' : !cost || cost === INVENTED_COST ? NOT_VERIFIED : cost,
    hours: !hours || hours === AMBIGUOUS_HOURS ? NOT_VERIFIED : hours,
    // The backend reports true only when a water tag says yes; false also means "not mapped".
    water: s.has_potable_water === true ? 'Yes, fresh water fill is mapped here' : NOT_VERIFIED,
    showWaterBadge: s.has_potable_water === true,
    showFreeBadge: free,
  };
}

export type Outcome =
  | { kind: 'results'; stations: unknown[]; note?: string }
  | { kind: 'no_results' | 'unavailable' | 'timeout' | 'server_error' | 'network' | 'rejected' | 'entitlement'; message: string };

const NOT_PROOF = 'This does not mean there are no dump stations nearby.';

/** A successful response: results, possibly incomplete, or a real empty result. */
export function outcomeFromResponse(data: unknown, radiusMiles: number): Outcome {
  const list = data && typeof data === 'object' && Array.isArray((data as Record<string, unknown>).stations)
    ? (data as Record<string, unknown[]>).stations : null;
  if (!list) {
    return { kind: 'server_error', message: 'The server sent an unreadable answer, so the search did not complete. ' + NOT_PROOF };
  }
  if (!list.length) {
    return { kind: 'no_results', message: 'No dump stations are mapped within ' + radiusMiles + ' miles. Map data can be incomplete, and campgrounds may have dump stations that are not listed. ' + NOT_PROOF };
  }
  return list.length >= SERVER_RESULT_CAP
    ? { kind: 'results', stations: list, note: 'Showing the nearest ' + list.length + '. More may exist within ' + radiusMiles + ' miles; try a smaller radius to see them.' }
    : { kind: 'results', stations: list };
}

/** A failed request, classified so no failure reads as "none found". */
export function outcomeFromError(err: unknown): Outcome {
  const e = (err || {}) as { code?: string; message?: string; response?: { status?: number; data?: { detail?: unknown } } };
  const status = e.response?.status;
  const detail = typeof e.response?.data?.detail === 'string' ? e.response.data.detail : '';
  if (status === 401 || status === 403) return { kind: 'entitlement', message: 'Active subscription required.' };
  if (!e.response) {
    if (e.code === 'ECONNABORTED' || e.code === 'ETIMEDOUT' || /timeout/i.test(e.message || '')) {
      return { kind: 'timeout', message: 'The search timed out after 30 seconds. ' + NOT_PROOF + ' Try again, or use a smaller radius.' };
    }
    return { kind: 'network', message: 'No connection to RouteCast. Check your signal and try again. ' + NOT_PROOF };
  }
  if (status === 503 || status === 502 || status === 504) {
    return { kind: 'unavailable', message: (detail || 'Dump station map data is unavailable right now.') + ' ' + NOT_PROOF };
  }
  if (status === 400 || status === 422) {
    return { kind: 'rejected', message: 'The server could not use this location or radius. Check both and try again.' };
  }
  return { kind: 'server_error', message: 'RouteCast had a server error' + (status ? ' (HTTP ' + status + ')' : '') + ', so the search did not complete. ' + NOT_PROOF };
}
