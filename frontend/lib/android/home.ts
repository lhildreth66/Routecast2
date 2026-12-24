import { decodePolyline } from '../../app/utils/polyline';

export function heightFt(ft:string, inches:string) {
  if (!/^\d+$/.test(ft.trim()) || !/^\d+(?:\.\d+)?$/.test(inches.trim())) return null;
  const value = Number(ft) + Number(inches)/12;
  return Number(inches)<12 && value>0 && Number.isFinite(value) ? value : null;
}

export const HEIGHT_LIMITS_FT = { min: 6, max: 16 } as const;

/** Trips that need a measured height for clearance checks (Android). */
export const needsVehicleHeight = (truckerMode: boolean, vehicleType: string) => truckerMode || vehicleType === 'rv';

/** Validates the measured height. Never substitutes a default: invalid input returns a message instead. */
export function validateVehicleHeight(ft: string, inches: string):
  { ok: true; ft: number } | { ok: false; message: string } {
  if (!ft.trim() && !inches.trim()) {
    return { ok: false, message: 'Enter your measured vehicle height, including roof air conditioners and antennas.' };
  }
  const value = heightFt(ft, inches);
  if (value === null) {
    return { ok: false, message: 'Enter height as whole feet plus inches under 12, for example 13 ft 6 in. Enter 0 for no extra inches.' };
  }
  if (value < HEIGHT_LIMITS_FT.min || value > HEIGHT_LIMITS_FT.max) {
    return { ok: false, message: 'Enter a measured height between 6 ft and 16 ft. Loads over 16 ft need permitted oversize routing.' };
  }
  return { ok: true, ft: value };
}

type Route={origin:string;destination:string;stops?:{type:string;location:string}[];created_at:string};

export function routeFields(route:Route) {
  const origin = route?.origin?.trim();
  const destination = route?.destination?.trim();
  if (!origin || !destination || origin === 'Current Location') return null;
  return {origin,destination,coords:null,current:false,stops:Array.isArray(route.stops)?route.stops:[]};
}

export function mergeRoutes<T extends Route>(local:T[],remote:T[]) {
  const seen = new Set<string>();
  return [...local,...remote].sort((a,b)=>Date.parse(b.created_at)-Date.parse(a.created_at)).filter(r=>{
    const fields=routeFields(r);
    if (!fields) return false;
    const key=JSON.stringify([fields.origin,fields.destination]);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }).slice(0,10);
}

export const savedKey = (name:string, user:string) => name+':user:'+user;

// ─── Saved routes (Recent and Favorites) ─────────────────────────────────────
// Account-scoped storage, an explicit one-time import from the 1.0.179 shared keys, duplicate
// handling, removals that stay removed, and route endpoint coordinates.
//
// Ownership of 1.0.179 data, which carried no account information:
// - Only entries created on this device move. 1.0.179 gave those a Date.now() id (all
//   digits). Other ids were copies of server lists; the 1.0.179 favorites list was not
//   filtered by user, so those may belong to other people and never enter an account.
// - Nothing is imported without the signed-in user's explicit choice (see importLegacy).
// - The old keys are never written to or deleted.

export const LEGACY_KEYS = { recent: 'rc_recent_routes_v1', favorite: 'rc_favorite_routes_v1' } as const;
export const CLAIM_KEY = 'rc_saved_routes_legacy_claim_v1';
export const LIMITS = { recent: 10, favorite: 50 } as const;
export type Kind = keyof typeof LEGACY_KEYS;

export type Coord = { lat: number; lon: number };
export type Stop = { type: string; location: string };
export type SavedRoute = {
  id: string;
  origin: string;
  destination: string;
  stops: Stop[];
  is_favorite?: boolean;
  created_at: string;
  origin_coords?: Coord;
  destination_coords?: Coord;
};
export type Storage = {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
};

/** Same key format build 252 used, so its saved lists are kept. */
export const accountKey = (kind: Kind, userId: string) => savedKey(LEGACY_KEYS[kind], userId);

export function validCoord(c: unknown): Coord | null {
  const v = c as Coord;
  return v && typeof v === 'object' && Number.isFinite(v.lat) && Number.isFinite(v.lon) &&
    Math.abs(v.lat) <= 90 && Math.abs(v.lon) <= 180 ? { lat: v.lat, lon: v.lon } : null;
}

// Saved text is restored exactly as entered, apart from leading and trailing spaces.
const clean = (s: unknown) => (typeof s === 'string' ? s.trim() : '');

/** ISO time in UTC. The server writes UTC without a zone marker; read those as UTC, not local time. */
export function utcTime(value: unknown): string | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  const v = value.trim();
  const zoned = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(v) || !v.includes('T') ? v : v + 'Z';
  const t = Date.parse(zoned);
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
}

/** One stored entry made safe to use, or null when it cannot be routed. Coordinates are kept only if present and valid. */
export function sanitize(entry: unknown): SavedRoute | null {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null;
  const e = entry as Record<string, unknown>;
  const origin = clean(e.origin);
  const destination = clean(e.destination);
  if (!origin || !destination || origin === 'Current Location') return null;
  const id = clean(typeof e.id === 'number' ? String(e.id) : e.id);
  if (!id) return null;
  const stops = Array.isArray(e.stops) ? (e.stops as unknown[]).filter((s): s is Stop =>
    !!s && typeof (s as Stop).location === 'string' && !!clean((s as Stop).location) &&
    typeof (s as Stop).type === 'string').map(s => ({ type: s.type, location: clean(s.location) })) : [];
  const out: SavedRoute = { id, origin, destination, stops, created_at: utcTime(e.created_at) || new Date(0).toISOString() };
  if (typeof e.is_favorite === 'boolean') out.is_favorite = e.is_favorite;
  const oc = validCoord(e.origin_coords);
  const dc = validCoord(e.destination_coords);
  if (oc) out.origin_coords = oc;
  if (dc) out.destination_coords = dc;
  return out;
}

/** Parse a stored list. Corrupt JSON or a non-list reports ok:false. */
export function parseList(raw: string | null): { ok: boolean; list: SavedRoute[] } {
  if (raw == null || raw === '') return { ok: true, list: [] };
  try {
    const value = JSON.parse(raw);
    if (!Array.isArray(value)) return { ok: false, list: [] };
    return { ok: true, list: value.map(sanitize).filter((r): r is SavedRoute => !!r) };
  } catch {
    return { ok: false, list: [] };
  }
}

/** Text key for duplicates: case, spacing, commas and periods do not make a new route. */
export const textKey = (s: string) => s.toLowerCase().replace(/[.,]/g, ' ').replace(/\s+/g, ' ').trim();

function meters(a: Coord, b: Coord) {
  const r = Math.PI / 180;
  const h = Math.sin((b.lat - a.lat) * r / 2) ** 2 +
    Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin((b.lon - a.lon) * r / 2) ** 2;
  return 12742000 * Math.asin(Math.sqrt(Math.min(1, h)));
}
const DUPLICATE_METERS = 50;

const stopsKey = (r: SavedRoute) => r.stops.map(s => textKey(s.location)).join('|');

export function sameRoute(a: SavedRoute, b: SavedRoute) {
  if (stopsKey(a) !== stopsKey(b)) return false;
  if (textKey(a.origin) === textKey(b.origin) && textKey(a.destination) === textKey(b.destination)) return true;
  return !!(a.origin_coords && b.origin_coords && a.destination_coords && b.destination_coords &&
    meters(a.origin_coords, b.origin_coords) <= DUPLICATE_METERS &&
    meters(a.destination_coords, b.destination_coords) <= DUPLICATE_METERS);
}

/** Newest first, one entry per route. The newest copy wins; it only gains coordinates it lacks. */
export function dedupe(list: SavedRoute[], limit: number) {
  const sorted = [...list].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
  const out: SavedRoute[] = [];
  for (const r of sorted) {
    const kept = out.find(k => sameRoute(k, r));
    if (!kept) { out.push({ ...r }); continue; }
    if (!kept.origin_coords && r.origin_coords) kept.origin_coords = r.origin_coords;
    if (!kept.destination_coords && r.destination_coords) kept.destination_coords = r.destination_coords;
  }
  return out.slice(0, limit);
}

export const deviceCreated = (r: SavedRoute) => /^\d{10,}$/.test(r.id);

/** Start and end of the route the server actually computed (polyline6). Null when unavailable. */
export function endpointsFromGeometry(geometry: unknown): { origin_coords: Coord; destination_coords: Coord } | null {
  const pts = decodePolyline(geometry, 6);
  if (pts.length < 2) return null;
  const first = validCoord({ lat: pts[0][0], lon: pts[0][1] });
  const last = validCoord({ lat: pts[pts.length - 1][0], lon: pts[pts.length - 1][1] });
  return first && last ? { origin_coords: first, destination_coords: last } : null;
}

/** What selecting a saved route puts back on screen: its own text, stops and any stored coordinates. */
export function selectSaved(entry: unknown) {
  const r = sanitize(entry);
  if (!r) return null;
  return {
    origin: r.origin, destination: r.destination, stops: r.stops,
    endpoints: r.origin_coords && r.destination_coords
      ? { origin: r.origin, destination: r.destination, origin_coords: r.origin_coords, destination_coords: r.destination_coords }
      : null,
  };
}

export async function loadList(storage: Storage, kind: Kind, userId: string) {
  return parseList(await storage.getItem(accountKey(kind, userId)));
}

/** Current list for a write. An unreadable value is copied aside first, never discarded. */
async function listForWrite(storage: Storage, kind: Kind, userId: string) {
  const key = accountKey(kind, userId);
  const raw = await storage.getItem(key);
  const parsed = parseList(raw);
  if (!parsed.ok && raw != null) await storage.setItem(key + ':unreadable:' + Date.now(), raw);
  return parsed.list;
}

// Removals are remembered per account so a merge (server history, or a retried migration)
// cannot bring them back. A trip saved again later has a newer date and shows normally.
type Removal = { key: string; at: string };
const removedKey = (kind: Kind, userId: string) => accountKey(kind, userId) + ':removed';
const routeId = (r: SavedRoute) => JSON.stringify([textKey(r.origin), textKey(r.destination), stopsKey(r)]);

async function readRemovals(storage: Storage, kind: Kind, userId: string): Promise<Removal[]> {
  try {
    const v = JSON.parse((await storage.getItem(removedKey(kind, userId))) || '[]');
    return Array.isArray(v) ? v.filter(x => x && typeof x.key === 'string' && Number.isFinite(Date.parse(x.at))) : [];
  } catch { return []; }
}

/** Drop entries the user removed, unless the entry is newer than the removal. */
export async function withoutRemoved(storage: Storage, kind: Kind, userId: string, list: SavedRoute[]) {
  const removals = await readRemovals(storage, kind, userId);
  return list.filter(r => !removals.some(x =>
    (x.key === '*' || x.key === routeId(r)) && Date.parse(r.created_at) <= Date.parse(x.at)));
}

async function remember(storage: Storage, kind: Kind, userId: string, key: string) {
  const at = new Date().toISOString();
  const kept = key === '*' ? [] : (await readRemovals(storage, kind, userId)).filter(x => x.key !== key);
  await storage.setItem(removedKey(kind, userId), JSON.stringify([...kept, { key, at }].slice(-200)));
}

export async function addRoute(storage: Storage, kind: Kind, userId: string, entry: SavedRoute) {
  const route = sanitize(entry);
  if (!route) throw new Error('This route cannot be saved.');
  const current = await listForWrite(storage, kind, userId);
  const next = dedupe([route, ...current.filter(r => !sameRoute(r, route))], LIMITS[kind]);
  await storage.setItem(accountKey(kind, userId), JSON.stringify(next));
  return next;
}

/** Merge server history into recents. Newer local entries always win; removed routes stay removed. */
export async function mergeServerHistory(storage: Storage, userId: string, server: unknown[]) {
  const incoming = await withoutRemoved(storage, 'recent', userId,
    server.map(sanitize).filter((r): r is SavedRoute => !!r));
  const current = await listForWrite(storage, 'recent', userId);
  const next = dedupe([...current, ...incoming], LIMITS.recent);
  await storage.setItem(accountKey('recent', userId), JSON.stringify(next));
  return next;
}

export async function removeRoute(storage: Storage, kind: Kind, userId: string, id: string) {
  const current = await listForWrite(storage, kind, userId);
  const target = current.find(r => r.id === id);
  const next = current.filter(r => r.id !== id);
  await storage.setItem(accountKey(kind, userId), JSON.stringify(next));
  if (target) await remember(storage, kind, userId, routeId(target));
  return next;
}

export async function clearRoutes(storage: Storage, kind: Kind, userId: string) {
  await listForWrite(storage, kind, userId); // keeps a copy if the stored value was unreadable
  await storage.setItem(accountKey(kind, userId), '[]');
  await remember(storage, kind, userId, '*');
  return [] as SavedRoute[];
}

// ─── 1.0.179 routes: explicit import only ────────────────────────────────────
// 1.0.179 stored routes with no account information, so ownership cannot be established.
// Nothing is imported automatically. The signed-in user is told how many old routes were
// found (counts only, never their content) and decides whether to import them. Once one
// account imports them, no other account is offered them. The old keys are never changed.

type Claim = { user?: string; done?: boolean };
const declinedKey = (userId: string) => CLAIM_KEY + ':declined:' + userId;

async function readClaim(storage: Storage): Promise<Claim> {
  try { return JSON.parse((await storage.getItem(CLAIM_KEY)) || '{}') || {}; } catch { return {}; }
}

/** This device's own 1.0.179 routes, minus anything this user later removed. */
async function readLegacy(storage: Storage, userId: string) {
  const out = { routes: {} as Record<Kind, SavedRoute[]>, notOwned: { recent: 0, favorite: 0 }, unreadable: [] as Kind[] };
  for (const kind of ['recent', 'favorite'] as Kind[]) {
    const parsed = parseList(await storage.getItem(LEGACY_KEYS[kind]));
    if (!parsed.ok) out.unreadable.push(kind);
    const own = parsed.list.filter(deviceCreated);
    out.notOwned[kind] = parsed.list.length - own.length;
    out.routes[kind] = await withoutRemoved(storage, kind, userId, own);
  }
  return out;
}

export type LegacyStatus = {
  /** offer: ask the user · resume: this user chose to import and it was interrupted · others: do nothing */
  state: 'none' | 'offer' | 'resume' | 'imported' | 'declined' | 'claimed_by_other_account';
  counts: Record<Kind, number>;
  unreadable: Kind[];
};

/** Read-only: decides whether to ask this user about old routes. Writes nothing. */
export async function legacyStatus(storage: Storage, userId: string): Promise<LegacyStatus> {
  const empty = { recent: 0, favorite: 0 };
  const claim = await readClaim(storage);
  if (claim.user && claim.user !== userId) return { state: 'claimed_by_other_account', counts: empty, unreadable: [] };
  if (claim.user === userId && claim.done) return { state: 'imported', counts: empty, unreadable: [] };
  const legacy = await readLegacy(storage, userId);
  const counts = { recent: legacy.routes.recent.length, favorite: legacy.routes.favorite.length };
  if (claim.user === userId) return { state: 'resume', counts, unreadable: legacy.unreadable };
  if (!counts.recent && !counts.favorite) return { state: 'none', counts, unreadable: legacy.unreadable };
  if ((await storage.getItem(declinedKey(userId))) === 'true') return { state: 'declined', counts, unreadable: legacy.unreadable };
  return { state: 'offer', counts, unreadable: legacy.unreadable };
}

/** The user chose not to import. Recorded for this account only; other accounts may still be asked. */
export async function declineLegacy(storage: Storage, userId: string) {
  await storage.setItem(declinedKey(userId), 'true');
}

export type ImportResult = {
  status: 'imported' | 'already_imported' | 'claimed_by_other_account' | 'nothing_to_import';
  moved: Record<Kind, number>;
  notOwned: Record<Kind, number>;
  unreadable: Kind[];
};

/** Run only after the user explicitly chooses to import. Repeat-safe; never deletes or overwrites. */
export async function importLegacy(storage: Storage, userId: string): Promise<ImportResult> {
  const result: ImportResult = {
    status: 'nothing_to_import', moved: { recent: 0, favorite: 0 }, notOwned: { recent: 0, favorite: 0 }, unreadable: [],
  };
  const claim = await readClaim(storage);
  if (claim.user && claim.user !== userId) return { ...result, status: 'claimed_by_other_account' };
  if (claim.user === userId && claim.done) return { ...result, status: 'already_imported' };

  const legacy = await readLegacy(storage, userId);
  result.notOwned = legacy.notOwned;
  result.unreadable = legacy.unreadable;
  if (!legacy.routes.recent.length && !legacy.routes.favorite.length) return result;

  // Reserve the old data for this account before copying, so an interrupted import is
  // finished by this account and never offered to another account.
  await storage.setItem(CLAIM_KEY, JSON.stringify({ user: userId, done: false }));
  for (const kind of ['recent', 'favorite'] as Kind[]) {
    if (!legacy.routes[kind].length) continue;
    const current = await listForWrite(storage, kind, userId);
    const merged = dedupe([...current, ...legacy.routes[kind].map(r => ({ ...r, is_favorite: kind === 'favorite' }))], LIMITS[kind]);
    await storage.setItem(accountKey(kind, userId), JSON.stringify(merged));
    result.moved[kind] = Math.max(0, merged.length - current.length);
  }
  // An unreadable old list stays reserved (done:false) so this account can retry it later.
  if (!result.unreadable.length) await storage.setItem(CLAIM_KEY, JSON.stringify({ user: userId, done: true }));
  return { ...result, status: 'imported' };
}

// ─── Vehicle profile (Android) ───────────────────────────────────────────────
// Vehicle type, Trucker Mode and measured height, saved per account on this device so they
// survive restarts, screen changes and saved-route selection, and never carry over to a
// different account. Height is stored exactly as typed; every use validates it again.
export const VEHICLE_PROFILE_KEY = 'rc_vehicle_profile_v1';
export const VEHICLE_TYPE_IDS = ['car', 'suv', 'truck', 'semi', 'rv', 'motorcycle', 'trailer'] as const;
export type VehicleProfile = { vehicle_type: string; trucker_mode: boolean; height_feet: string; height_inches: string };
export const DEFAULT_VEHICLE_PROFILE: VehicleProfile = { vehicle_type: 'car', trucker_mode: false, height_feet: '', height_inches: '' };
export const profileKey = (userId: string) => savedKey(VEHICLE_PROFILE_KEY, userId);

const digitsField = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : typeof v === 'number' && Number.isFinite(v) ? String(v).slice(0, max) : '');

export function sanitizeProfile(value: unknown): VehicleProfile {
  const v = (value && typeof value === 'object' && !Array.isArray(value) ? value : {}) as Record<string, unknown>;
  return {
    vehicle_type: (VEHICLE_TYPE_IDS as readonly string[]).includes(v.vehicle_type as string) ? v.vehicle_type as string : 'car',
    trucker_mode: v.trucker_mode === true,
    height_feet: digitsField(v.height_feet, 4),
    height_inches: digitsField(v.height_inches, 6),
  };
}

/** Saved profile for this account, or the defaults. An unreadable value is copied aside, not lost. */
export async function loadVehicleProfile(storage: Storage, userId: string): Promise<{ ok: boolean; profile: VehicleProfile; found: boolean }> {
  const key = profileKey(userId);
  const raw = await storage.getItem(key);
  if (raw == null) return { ok: true, profile: { ...DEFAULT_VEHICLE_PROFILE }, found: false };
  try {
    return { ok: true, profile: sanitizeProfile(JSON.parse(raw)), found: true };
  } catch {
    await storage.setItem(key + ':unreadable:' + Date.now(), raw);
    return { ok: false, profile: { ...DEFAULT_VEHICLE_PROFILE }, found: false };
  }
}

export async function saveVehicleProfile(storage: Storage, userId: string, profile: VehicleProfile) {
  await storage.setItem(profileKey(userId), JSON.stringify(sanitizeProfile(profile)));
}

/** The validated height for a profile that needs one; null when not needed or not valid. */
export function profileHeightFt(p: VehicleProfile): number | null {
  if (!needsVehicleHeight(p.trucker_mode, p.vehicle_type)) return null;
  const r = validateVehicleHeight(p.height_feet, p.height_inches);
  return r.ok ? r.ft : null;
}
