// Android Starlink obstruction lookup: mapped trees and buildings within 75 m of a point,
// from OpenStreetMap via Overpass, with direction and distance. Mapped data is a hint, never
// a measurement: it cannot confirm a clear sky view or Starlink service.
import { compass } from './sunWind';

export const SKY_RADIUS_M = 75;
export const TOTAL_BUDGET_MS = 20000;
export const CACHE_TTL_MS = 10 * 60 * 1000;
const CACHE_MAX = 20;

// Main public instance first, then the instance formerly named overpass.kumi.systems, under
// its current name.
export const OVERPASS_HOSTS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
];

export type Kind = 'building' | 'tree' | 'wooded_area';
export type Obstruction = { kind: Kind; name?: string; distance_m: number; bearing_deg: number; direction: string; inside: boolean };

/** Query for obstructions near a point, with geometry so positions can be measured. */
export function skyQuery(lat: number, lon: number) {
  const at = '(around:' + SKY_RADIUS_M + ',' + lat.toFixed(6) + ',' + lon.toFixed(6) + ')';
  return '[out:json][timeout:15];(' +
    'way[building]' + at + ';relation[building]' + at + ';' +
    'node[natural=tree]' + at + ';' +
    'way[natural~"^(wood|tree_row)$"]' + at + ';relation[natural=wood]' + at + ';' +
    'way[landuse=forest]' + at + ';relation[landuse=forest]' + at + ';' +
    ');out tags geom;';
}

type LatLon = { lat: number; lon: number };
const valid = (p: unknown): p is LatLon => {
  const v = p as LatLon;
  return !!v && Number.isFinite(v.lat) && Number.isFinite(v.lon) && Math.abs(v.lat) <= 90 && Math.abs(v.lon) <= 180;
};

function kindOf(tags: Record<string, string> | undefined, type: string): Kind | null {
  if (!tags) return null;
  if (tags.building && tags.building !== 'no') return 'building';
  if (type === 'node' && tags.natural === 'tree') return 'tree';
  if (tags.natural === 'wood' || tags.natural === 'tree_row' || tags.landuse === 'forest') return 'wooded_area';
  return null;
}

// Local flat projection in metres around the origin (accurate at this 75 m scale).
function project(o: LatLon, p: LatLon) {
  const kx = 111320 * Math.cos(o.lat * Math.PI / 180);
  return { x: (p.lon - o.lon) * kx, y: (p.lat - o.lat) * 111320 };
}

export function bearingDeg(from: LatLon, to: LatLon) {
  const r = Math.PI / 180;
  const y = Math.sin((to.lon - from.lon) * r) * Math.cos(to.lat * r);
  const x = Math.cos(from.lat * r) * Math.sin(to.lat * r) - Math.sin(from.lat * r) * Math.cos(to.lat * r) * Math.cos((to.lon - from.lon) * r);
  return (Math.atan2(y, x) / r + 360) % 360;
}

export function distanceM(a: LatLon, b: LatLon) {
  const r = Math.PI / 180;
  const h = Math.sin((b.lat - a.lat) * r / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin((b.lon - a.lon) * r / 2) ** 2;
  return 12742000 * Math.asin(Math.sqrt(Math.min(1, h)));
}

/** Nearest point of a line or ring to the origin; `inside` when a closed ring contains it. */
function nearestOnShape(o: LatLon, pts: LatLon[], closed: boolean): { point: LatLon; inside: boolean } {
  const P = pts.map(p => project(o, p));
  let best = { d: Infinity, x: P[0].x, y: P[0].y };
  for (let i = 0; i + 1 < P.length; i++) {
    const a = P[i], b = P[i + 1], dx = b.x - a.x, dy = b.y - a.y;
    const t = dx === 0 && dy === 0 ? 0 : Math.max(0, Math.min(1, -(a.x * dx + a.y * dy) / (dx * dx + dy * dy)));
    const x = a.x + t * dx, y = a.y + t * dy, d = Math.hypot(x, y);
    if (d < best.d) best = { d, x, y };
  }
  let inside = false;
  if (closed && P.length >= 4) {
    for (let i = 0, j = P.length - 1; i < P.length; j = i++) {
      if ((P[i].y > 0) !== (P[j].y > 0) && 0 < (P[j].x - P[i].x) * (0 - P[i].y) / (P[j].y - P[i].y) + P[i].x) inside = !inside;
    }
  }
  const kx = 111320 * Math.cos(o.lat * Math.PI / 180);
  return { point: { lat: o.lat + best.y / 111320, lon: o.lon + best.x / kx }, inside };
}

/** Mapped obstructions within 75 m, nearest first. Elements without usable geometry are counted, never guessed. */
export function parseObstructions(elements: unknown[], origin: LatLon): { items: Obstruction[]; skipped: number } {
  const items: Obstruction[] = [];
  let skipped = 0;
  for (const raw of elements) {
    const e = raw as { type?: string; lat?: number; lon?: number; tags?: Record<string, string>;
      geometry?: LatLon[]; members?: { geometry?: LatLon[] }[] };
    if (!e || typeof e !== 'object') { skipped++; continue; }
    const kind = kindOf(e.tags, e.type || '');
    if (!kind) continue;
    let nearest: { point: LatLon; inside: boolean } | null = null;
    if (e.type === 'node') {
      const at = { lat: e.lat, lon: e.lon };
      if (valid(at)) nearest = { point: at, inside: false };
    } else {
      const shapes = e.type === 'relation'
        ? (e.members || []).map(m => (m.geometry || []).filter(valid))
        : [(e.geometry || []).filter(valid)];
      for (const pts of shapes) {
        if (pts.length < 2) continue;
        const closed = pts.length >= 4 && pts[0].lat === pts[pts.length - 1].lat && pts[0].lon === pts[pts.length - 1].lon;
        const n = nearestOnShape(origin, pts, closed);
        if (!nearest || n.inside || distanceM(origin, n.point) < distanceM(origin, nearest.point)) nearest = n;
        if (n.inside) break;
      }
    }
    if (!nearest) { skipped++; continue; }
    const d = nearest.inside ? 0 : distanceM(origin, nearest.point);
    if (d > SKY_RADIUS_M) continue;
    const b = bearingDeg(origin, nearest.point);
    items.push({ kind, name: e.tags?.name || undefined, distance_m: Math.round(d), bearing_deg: Math.round(b),
      direction: nearest.inside ? '' : (compass(b) || ''), inside: nearest.inside });
  }
  items.sort((a, b) => a.distance_m - b.distance_m);
  return { items, skipped };
}

export type FetchResult =
  | { status: 'complete' | 'partial'; elements: unknown[]; remark?: string; host: string }
  | { status: 'unavailable'; reason: 'timeout' | 'error' | 'malformed' };

type Post = (url: string, body: string, timeoutMs: number) => Promise<unknown>;

/** Try each host within one 20 s budget. A partial answer is kept, unless a later host gives a complete one. */
export async function fetchOverpass(query: string, post: Post, now: () => number = Date.now): Promise<FetchResult> {
  const deadline = now() + TOTAL_BUDGET_MS;
  let partial: FetchResult | null = null;
  let reason: 'timeout' | 'error' | 'malformed' = 'error';
  for (const host of OVERPASS_HOSTS) {
    const remaining = deadline - now();
    if (remaining <= 500) { reason = 'timeout'; break; }
    try {
      const data = await post(host, 'data=' + encodeURIComponent(query), remaining) as Record<string, unknown> | null;
      const elements = data && Array.isArray(data.elements) ? data.elements : null;
      if (!elements || !elements.every(x => x !== null && typeof x === 'object' && !Array.isArray(x))) { reason = 'malformed'; continue; }
      const remark = typeof data!.remark === 'string' ? data!.remark : undefined;
      if (!remark) return { status: 'complete', elements, host };
      partial = partial || { status: 'partial', elements, remark, host };
    } catch (err) {
      const e = err as { code?: string; message?: string };
      reason = e?.code === 'ECONNABORTED' || /timeout/i.test(e?.message || '') ? 'timeout' : 'error';
    }
  }
  return partial || { status: 'unavailable', reason };
}

// ─── 10-minute cache of complete answers, keyed by the exact point ─────────────
type Entry = { at: number; result: FetchResult };
const cache = new Map<string, Entry>();
export const cacheKey = (lat: number, lon: number) => lat.toFixed(5) + ',' + lon.toFixed(5);
export function cacheGet(key: string, now = Date.now()) {
  const e = cache.get(key);
  if (!e) return null;
  if (now - e.at > CACHE_TTL_MS) { cache.delete(key); return null; }
  return e;
}
export function cachePut(key: string, result: FetchResult, now = Date.now()) {
  if (result.status !== 'complete') return; // partial or failed answers are never cached
  cache.delete(key);
  cache.set(key, { at: now, result });
  while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value as string);
}
export const cacheClear = () => cache.clear();

export type SkyReport = {
  state: 'found' | 'none_mapped' | 'incomplete' | 'unavailable';
  headline: string;
  items: Obstruction[];
  note: string;
};

const LIMITS_NOTE = 'OpenStreetMap often misses trees and buildings. This cannot confirm a clear view of the sky or Starlink service; check the dish location with the Starlink app.';

export function skyReport(result: FetchResult, origin: LatLon): SkyReport {
  if (result.status === 'unavailable') {
    const why = result.reason === 'timeout' ? 'The map service did not answer within 20 seconds.'
      : result.reason === 'malformed' ? 'The map service sent an answer RouteCast could not read.'
      : 'The map service is unavailable right now.';
    return { state: 'unavailable', headline: why + ' Try again later, and use the sky checklist below meanwhile.', items: [], note: '' };
  }
  const { items, skipped } = parseObstructions(result.elements, origin);
  if (result.status === 'partial' || skipped > 0) {
    return { state: 'incomplete', items,
      headline: (result.status === 'partial' ? 'The map service returned incomplete data.' : 'Some map records had no usable position.') +
        (items.length ? ' Showing what loaded; there may be more obstructions.' : ' No obstructions loaded, but there may be some.'),
      note: LIMITS_NOTE };
  }
  if (!items.length) {
    return { state: 'none_mapped', items, note: LIMITS_NOTE,
      headline: 'No trees or buildings are mapped within 75 m. Map records are often incomplete, so the sky view is still unknown.' };
  }
  return { state: 'found', items, note: LIMITS_NOTE,
    headline: items.length + ' mapped obstruction' + (items.length === 1 ? '' : 's') + ' within 75 m of this point:' };
}

const LABEL: Record<Kind, string> = { building: 'Building', tree: 'Tree', wooded_area: 'Wooded area' };
export function describe(o: Obstruction) {
  const what = LABEL[o.kind] + (o.name ? ' (' + o.name + ')' : '');
  return o.inside ? what + ' · this point is inside it' : what + ' · ' + o.distance_m + ' m ' + o.direction;
}
