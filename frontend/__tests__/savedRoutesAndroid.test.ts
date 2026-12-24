import * as saved from '../lib/android/home';

// In-memory stand-in for AsyncStorage. `failOnSet` makes the Nth write throw to simulate a crash.
function memory(initial: Record<string, string> = {}, failOnSet?: number) {
  const data: Record<string, string> = { ...initial };
  let sets = 0;
  return {
    data,
    async getItem(k: string) { return k in data ? data[k] : null; },
    async setItem(k: string, v: string) {
      sets += 1;
      if (failOnSet && sets === failOnSet) throw new Error('simulated crash');
      data[k] = v;
    },
  };
}
const backups = (s: { data: Record<string, string> }) => Object.keys(s.data).filter(k => k.includes(':unreadable:'));

const route = (id: string, origin: string, destination: string, created = '2026-11-01T10:00:00.000Z', extra: object = {}) =>
  ({ id, origin, destination, stops: [], created_at: created, ...extra });

// 1.0.179 wrote Date.now() ids for routes made on the device; server copies carried UUIDs.
const DEVICE_A = route('1730455200000', 'Durham, NC', 'Raleigh, NC', '2026-11-01T10:00:00.000Z');
const DEVICE_B = route('1730541600000', 'Okeechobee, FL', 'Sebring, FL', '2026-11-02T10:00:00.000Z');
const SERVER_COPY = route('5f0e7c9a-2b1d-4c3e-9f8a-1a2b3c4d5e6f', 'Someone Else, TX', 'Austin, TX', '2026-11-03T10:00:00.000Z');

const legacy = (recent: unknown, favorite: unknown) => ({
  [saved.LEGACY_KEYS.recent]: JSON.stringify(recent),
  [saved.LEGACY_KEYS.favorite]: JSON.stringify(favorite),
});

describe('explicit import of 1.0.179 routes', () => {
  test('empty device: nothing to offer or import, nothing written', async () => {
    const s = memory();
    expect((await saved.legacyStatus(s, 'u1')).state).toBe('none');
    expect((await saved.importLegacy(s, 'u1')).status).toBe('nothing_to_import');
    expect(s.data).toEqual({});
  });

  test('old routes are only offered: checking writes nothing and assigns nothing', async () => {
    const init = legacy([DEVICE_A, DEVICE_B], [DEVICE_A, SERVER_COPY]);
    const s = memory(init);
    const st = await saved.legacyStatus(s, 'u1');
    expect(st).toEqual({ state: 'offer', counts: { recent: 2, favorite: 1 }, unreadable: [] });
    expect(s.data).toEqual(init);
    expect((await saved.loadList(s, 'recent', 'u1')).list).toEqual([]);
  });

  test('every account on the device is offered the counts only until one imports', async () => {
    const s = memory(legacy([DEVICE_A], [DEVICE_B]));
    expect((await saved.legacyStatus(s, 'A')).state).toBe('offer');
    expect((await saved.legacyStatus(s, 'B')).state).toBe('offer');
    await saved.importLegacy(s, 'B');
    expect(await saved.legacyStatus(s, 'A')).toEqual({ state: 'claimed_by_other_account', counts: { recent: 0, favorite: 0 }, unreadable: [] });
    expect((await saved.importLegacy(s, 'A')).status).toBe('claimed_by_other_account');
    expect((await saved.loadList(s, 'recent', 'A')).list).toEqual([]);
    expect((await saved.legacyStatus(s, 'B')).state).toBe('imported');
  });

  test("Don't import is remembered for that account only; the old data stays", async () => {
    const init = legacy([DEVICE_A], []);
    const s = memory(init);
    await saved.declineLegacy(s, 'A');
    expect((await saved.legacyStatus(s, 'A')).state).toBe('declined');
    expect((await saved.legacyStatus(s, 'B')).state).toBe('offer');
    expect(s.data[saved.LEGACY_KEYS.recent]).toBe(init[saved.LEGACY_KEYS.recent]);
  });

  test('moves device-created recents and favorites; old keys left byte-for-byte', async () => {
    const init = legacy([DEVICE_A, DEVICE_B], [DEVICE_A]);
    const s = memory(init);
    const r = await saved.importLegacy(s, 'u1');
    expect(r).toMatchObject({ status: 'imported', moved: { recent: 2, favorite: 1 } });
    expect((await saved.loadList(s, 'recent', 'u1')).list.map(x => x.id)).toEqual([DEVICE_B.id, DEVICE_A.id]);
    expect((await saved.loadList(s, 'favorite', 'u1')).list[0]).toMatchObject({ id: DEVICE_A.id, is_favorite: true });
    expect(s.data[saved.LEGACY_KEYS.recent]).toBe(init[saved.LEGACY_KEYS.recent]);
    expect(s.data[saved.LEGACY_KEYS.favorite]).toBe(init[saved.LEGACY_KEYS.favorite]);
  });

  test('server-sourced favorites (any user) are never copied into an account', async () => {
    const s = memory(legacy([], [DEVICE_A, SERVER_COPY]));
    const r = await saved.importLegacy(s, 'u1');
    expect(r.notOwned.favorite).toBe(1);
    expect((await saved.loadList(s, 'favorite', 'u1')).list.map(x => x.id)).toEqual([DEVICE_A.id]);
  });

  test('coordinates in original records are kept; missing ones are not invented', async () => {
    const withCoords = { ...DEVICE_A, origin_coords: { lat: 35.9940, lon: -78.8986 }, destination_coords: { lat: 35.7796, lon: -78.6382 } };
    const s = memory(legacy([withCoords, DEVICE_B], []));
    await saved.importLegacy(s, 'u1');
    const list = (await saved.loadList(s, 'recent', 'u1')).list;
    expect(list.find(x => x.id === DEVICE_A.id)).toMatchObject({ origin_coords: withCoords.origin_coords, destination_coords: withCoords.destination_coords });
    const b = list.find(x => x.id === DEVICE_B.id)!;
    expect(b.origin_coords).toBeUndefined();
    expect(b.destination_coords).toBeUndefined();
  });

  test('running again is a no-op and never duplicates', async () => {
    const s = memory(legacy([DEVICE_A, DEVICE_B], [DEVICE_A]));
    await saved.importLegacy(s, 'u1');
    const snapshot = { ...s.data };
    expect((await saved.importLegacy(s, 'u1')).status).toBe('already_imported');
    expect(s.data).toEqual(snapshot);
  });

  test('existing account lists (build 252) are kept and merged on import, never overwritten', async () => {
    const newer = route('1734000000000', 'Durham NC', 'Chapel Hill, NC', '2026-12-15T10:00:00.000Z');
    const s = memory({ ...legacy([DEVICE_A], []), [saved.accountKey('recent', 'u1')]: JSON.stringify([newer]) });
    await saved.importLegacy(s, 'u1');
    expect((await saved.loadList(s, 'recent', 'u1')).list.map(x => x.id)).toEqual([newer.id, DEVICE_A.id]);
  });

  test('duplicates between old and new storage are merged once; the newer entry wins', async () => {
    const same = route('1734000000001', '  durham nc ', 'RALEIGH,  NC.', '2026-12-15T10:00:00.000Z');
    const s = memory({ ...legacy([DEVICE_A], []), [saved.accountKey('recent', 'u1')]: JSON.stringify([same]) });
    await saved.importLegacy(s, 'u1');
    const list = (await saved.loadList(s, 'recent', 'u1')).list;
    expect(list).toHaveLength(1);
    expect(list[0].id).toBe(same.id);
  });

  test('interrupted import: the same account resumes it; other accounts are never offered the data', async () => {
    // Writes: 1 = claim reserve, 2 = recent list, 3 = favorite list (crash), 4 = claim done.
    const s = memory(legacy([DEVICE_A], [DEVICE_B]), 3);
    await expect(saved.importLegacy(s, 'u1')).rejects.toThrow('simulated crash');
    expect(JSON.parse(s.data[saved.CLAIM_KEY])).toEqual({ user: 'u1', done: false });
    expect((await saved.legacyStatus(s, 'u1')).state).toBe('resume');
    expect((await saved.legacyStatus(s, 'u2')).state).toBe('claimed_by_other_account');
    expect((await saved.importLegacy(s, 'u2')).status).toBe('claimed_by_other_account');
    expect((await saved.importLegacy(s, 'u1')).status).toBe('imported');
    expect((await saved.loadList(s, 'recent', 'u1')).list).toHaveLength(1);
    expect((await saved.loadList(s, 'favorite', 'u1')).list).toHaveLength(1);
    expect(JSON.parse(s.data[saved.CLAIM_KEY])).toEqual({ user: 'u1', done: true });
  });

  test('a favorite deleted after a partial import does not come back when the import resumes', async () => {
    const s = memory(legacy([DEVICE_B], [DEVICE_A]), 3); // crash after the recent list is written
    await expect(saved.importLegacy(s, 'u1')).rejects.toThrow();
    // Simulate: favorites were written by a later attempt, user deletes one, the import is resumed.
    const s2 = memory({ ...s.data, [saved.CLAIM_KEY]: JSON.stringify({ user: 'u1', done: false }) });
    await saved.importLegacy(s2, 'u1');
    await saved.removeRoute(s2, 'favorite', 'u1', DEVICE_A.id);
    s2.data[saved.CLAIM_KEY] = JSON.stringify({ user: 'u1', done: false }); // e.g. an unreadable list forces retries
    await saved.importLegacy(s2, 'u1');
    expect((await saved.loadList(s2, 'favorite', 'u1')).list).toEqual([]);
  });

  test('unreadable old list: reported, left untouched, readable list still imports, retried later', async () => {
    const s = memory({ [saved.LEGACY_KEYS.recent]: '{not json', [saved.LEGACY_KEYS.favorite]: JSON.stringify([DEVICE_B]) });
    const r = await saved.importLegacy(s, 'u1');
    expect(r.unreadable).toEqual(['recent']);
    expect(s.data[saved.LEGACY_KEYS.recent]).toBe('{not json');
    expect((await saved.loadList(s, 'favorite', 'u1')).list).toHaveLength(1);
    expect(JSON.parse(s.data[saved.CLAIM_KEY]).done).toBe(false);
  });

  test('unreadable account list: copied aside before the import merges, nothing lost', async () => {
    const s = memory({ ...legacy([DEVICE_A], []), [saved.accountKey('recent', 'u1')]: 'garbage' });
    await saved.importLegacy(s, 'u1');
    expect(backups(s).map(k => s.data[k])).toEqual(['garbage']);
    expect((await saved.loadList(s, 'recent', 'u1')).list.map(x => x.id)).toEqual([DEVICE_A.id]);
  });

  test('unusable old entries are skipped, not imported', async () => {
    const s = memory(legacy([
      null, 42, 'text', { id: '1730455200001', origin: 'Current Location', destination: 'X', created_at: '2026-11-01' },
      { id: '1730455200002', origin: 'A', destination: '', created_at: '2026-11-01' }, DEVICE_A,
    ], 'not a list'));
    const r = await saved.importLegacy(s, 'u1');
    expect(r.unreadable).toEqual(['favorite']);
    expect((await saved.loadList(s, 'recent', 'u1')).list.map(x => x.id)).toEqual([DEVICE_A.id]);
  });
});

describe('upgrade and account switching', () => {
  test('1.0.179 → this build, user imports: old routes appear, new saves and server history merge, nothing lost', async () => {
    const s = memory(legacy([DEVICE_A], [DEVICE_B]));
    await saved.importLegacy(s, 'u1');
    await saved.addRoute(s, 'recent', 'u1', route('1734400000000', 'Gregson St, Durham, NC', 'Chapel Hill St, Durham, NC', '2026-12-17T14:00:00.000Z'));
    await saved.mergeServerHistory(s, 'u1', [route('srv-1', 'Cary, NC', 'Apex, NC', '2026-12-10T09:00:00')]);
    expect((await saved.loadList(s, 'recent', 'u1')).list.map(x => x.id)).toEqual(['1734400000000', 'srv-1', DEVICE_A.id]);
    expect((await saved.loadList(s, 'favorite', 'u1')).list.map(x => x.id)).toEqual([DEVICE_B.id]);
  });

  test('A signs in, B signs in, A signs back in: each sees only their own routes', async () => {
    const s = memory(legacy([DEVICE_A], [DEVICE_B]));
    await saved.importLegacy(s, 'A');
    await saved.addRoute(s, 'favorite', 'A', route('1734400000001', 'A home', 'A work', '2026-12-17T10:00:00Z'));
    expect((await saved.legacyStatus(s, 'B')).state).toBe('claimed_by_other_account');
    await saved.addRoute(s, 'favorite', 'B', route('1734400000002', 'B home', 'B work', '2026-12-17T11:00:00Z'));
    expect((await saved.loadList(s, 'favorite', 'B')).list.map(x => x.origin)).toEqual(['B home']);
    expect((await saved.loadList(s, 'recent', 'B')).list).toEqual([]);
    expect((await saved.legacyStatus(s, 'A')).state).toBe('imported');
    expect((await saved.loadList(s, 'favorite', 'A')).list.map(x => x.origin)).toEqual(['A home', 'Okeechobee, FL']);
    expect((await saved.loadList(s, 'recent', 'A')).list.map(x => x.id)).toEqual([DEVICE_A.id]);
  });

  test('lists survive app restart and sign-out/sign-in (storage is per account, not per session)', async () => {
    const s = memory();
    await saved.addRoute(s, 'recent', 'u1', DEVICE_A);
    const reopened = memory(s.data); // a fresh process reading the same device storage
    expect((await saved.loadList(reopened, 'recent', 'u1')).list[0].id).toBe(DEVICE_A.id);
  });
});

describe('saving, selecting and deleting', () => {
  test('saving the same route again keeps one entry, newest first', async () => {
    const s = memory();
    await saved.addRoute(s, 'recent', 'u1', DEVICE_A);
    await saved.addRoute(s, 'recent', 'u1', DEVICE_B);
    const again = route('1734999999999', 'durham nc', 'raleigh nc', '2026-12-17T10:00:00.000Z');
    expect((await saved.addRoute(s, 'recent', 'u1', again)).map(x => x.id)).toEqual([again.id, DEVICE_B.id]);
  });

  test('different stops make a different route', async () => {
    const s = memory();
    await saved.addRoute(s, 'recent', 'u1', DEVICE_A);
    const withStop = { ...DEVICE_A, id: '1734999999998', created_at: '2026-12-17T10:00:00.000Z', stops: [{ type: 'fuel', location: 'Cary, NC' }] };
    expect(await saved.addRoute(s, 'recent', 'u1', withStop)).toHaveLength(2);
  });

  test('same coordinates under different wording count as a duplicate', () => {
    const a = saved.sanitize(route('1', 'Gregson St & W Main St, Durham', 'Raleigh', '2026-12-01T00:00:00Z',
      { origin_coords: { lat: 35.99686, lon: -78.90696 }, destination_coords: { lat: 35.7796, lon: -78.6382 } }))!;
    const b = saved.sanitize(route('2', 'W Main and Gregson, Durham NC', 'Raleigh, North Carolina', '2026-12-02T00:00:00Z',
      { origin_coords: { lat: 35.99690, lon: -78.90700 }, destination_coords: { lat: 35.7796, lon: -78.6382 } }))!;
    expect(saved.dedupe([a, b], 10)).toHaveLength(1);
  });

  test('limits: 10 recents, 50 favorites', async () => {
    const s = memory();
    for (let i = 0; i < 12; i++) await saved.addRoute(s, 'recent', 'u1', route(String(1730000000000 + i), 'O' + i, 'D', new Date(Date.UTC(2026, 10, 1 + i)).toISOString()));
    expect((await saved.loadList(s, 'recent', 'u1')).list).toHaveLength(10);
    for (let i = 0; i < 55; i++) await saved.addRoute(s, 'favorite', 'u1', route(String(1730000000000 + i), 'O' + i, 'D', new Date(Date.UTC(2026, 0, 1, i)).toISOString()));
    expect((await saved.loadList(s, 'favorite', 'u1')).list).toHaveLength(50);
  });

  test('selecting a saved route restores its own text, stops and stored coordinates exactly', () => {
    const entry = route('1734000000005', 'West Main Street & South Gregson Street, Durham, NC',
      'West Chapel Hill Street & South Gregson Street, Durham, NC', '2026-12-17T10:00:00Z', {
        stops: [{ type: 'fuel', location: 'Durham Station' }],
        origin_coords: { lat: 35.998512, lon: -78.906634 }, destination_coords: { lat: 35.992003, lon: -78.90715 } });
    expect(saved.selectSaved(entry)).toEqual({
      origin: entry.origin, destination: entry.destination, stops: entry.stops,
      endpoints: { origin: entry.origin, destination: entry.destination,
        origin_coords: { lat: 35.998512, lon: -78.906634 }, destination_coords: { lat: 35.992003, lon: -78.90715 } },
    });
    expect(saved.selectSaved(DEVICE_A)!.endpoints).toBeNull();
    expect(saved.selectSaved({ ...DEVICE_A, origin: 'Current Location' })).toBeNull();
  });

  test('a deleted recent stays deleted when server history is merged; a later trip returns', async () => {
    const s = memory();
    await saved.addRoute(s, 'recent', 'u1', DEVICE_A);
    expect(await saved.removeRoute(s, 'recent', 'u1', DEVICE_A.id)).toEqual([]);
    expect(await saved.mergeServerHistory(s, 'u1', [route('srv-1', 'Durham, NC', 'Raleigh, NC', '2026-11-01T10:00:00')])).toEqual([]);
    const later = route('srv-2', 'Durham, NC', 'Raleigh, NC', new Date(Date.now() + 60000).toISOString());
    expect(await saved.mergeServerHistory(s, 'u1', [later])).toHaveLength(1);
  });

  test('clear removes all recents and suppresses older server history', async () => {
    const s = memory();
    await saved.addRoute(s, 'recent', 'u1', DEVICE_A);
    await saved.addRoute(s, 'recent', 'u1', DEVICE_B);
    expect(await saved.clearRoutes(s, 'recent', 'u1')).toEqual([]);
    expect(await saved.mergeServerHistory(s, 'u1', [DEVICE_A, DEVICE_B])).toEqual([]);
  });

  test('removing a favorite does not touch recents or other accounts', async () => {
    const s = memory();
    await saved.addRoute(s, 'favorite', 'u1', DEVICE_A);
    await saved.addRoute(s, 'recent', 'u1', DEVICE_A);
    await saved.addRoute(s, 'favorite', 'u2', DEVICE_A);
    await saved.removeRoute(s, 'favorite', 'u1', DEVICE_A.id);
    expect((await saved.loadList(s, 'recent', 'u1')).list).toHaveLength(1);
    expect((await saved.loadList(s, 'favorite', 'u2')).list).toHaveLength(1);
  });

  test('saving over an unreadable list keeps a copy of it first', async () => {
    const s = memory({ [saved.accountKey('favorite', 'u1')]: '[{"broken"' });
    expect(await saved.addRoute(s, 'favorite', 'u1', DEVICE_A)).toHaveLength(1);
    expect(backups(s).map(k => s.data[k])).toEqual(['[{"broken"']);
  });
});

describe('server history versus local routes', () => {
  const local = route('1734300000000', 'Durham, NC', 'Raleigh, NC', '2026-12-16T15:00:00.000Z',
    { origin_coords: { lat: 35.994, lon: -78.8986 }, destination_coords: { lat: 35.7796, lon: -78.6382 } });

  test('an older server copy never replaces a newer local route', async () => {
    const s = memory({ [saved.accountKey('recent', 'u1')]: JSON.stringify([local]) });
    const merged = await saved.mergeServerHistory(s, 'u1', [route('srv', 'Durham, NC', 'Raleigh, NC', '2026-12-16T09:00:00')]);
    expect(merged).toEqual([expect.objectContaining({ id: local.id, origin_coords: local.origin_coords })]);
  });

  test('server times without a zone are read as UTC, not local time', () => {
    expect(saved.utcTime('2026-12-16T09:00:00')).toBe('2026-12-16T09:00:00.000Z');
    expect(saved.utcTime('2026-12-16T09:00:00.123456')).toBe('2026-12-16T09:00:00.123Z');
    expect(saved.utcTime('2026-12-16T04:00:00-05:00')).toBe('2026-12-16T09:00:00.000Z');
    expect(saved.utcTime('nonsense')).toBeNull();
  });

  test('a newer server copy keeps the coordinates saved locally', async () => {
    const s = memory({ [saved.accountKey('recent', 'u1')]: JSON.stringify([local]) });
    const merged = await saved.mergeServerHistory(s, 'u1', [route('srv', 'Durham, NC', 'Raleigh, NC', '2026-12-17T09:00:00')]);
    expect(merged).toHaveLength(1);
    expect(merged[0]).toMatchObject({ id: 'srv', origin_coords: local.origin_coords });
  });

  test('server history is merged even when the stored list was unreadable (a copy is kept)', async () => {
    const s = memory({ [saved.accountKey('recent', 'u1')]: '{oops' });
    expect(await saved.mergeServerHistory(s, 'u1', [DEVICE_A])).toHaveLength(1);
    expect(backups(s)).toHaveLength(1);
  });
});

describe('coordinates from the computed route', () => {
  function encode(points: [number, number][]) {
    let out = '', pl = 0, pn = 0;
    const enc = (v: number) => { v = v < 0 ? ~(v << 1) : v << 1; let s = ''; while (v >= 0x20) { s += String.fromCharCode((0x20 | (v & 0x1f)) + 63); v >>= 5; } return s + String.fromCharCode(v + 63); };
    for (const [lat, lon] of points) {
      const la = Math.round(lat * 1e6), lo = Math.round(lon * 1e6);
      out += enc(la - pl) + enc(lo - pn); pl = la; pn = lo;
    }
    return out;
  }

  test('endpoints come from the server route geometry, or none at all', () => {
    const g = encode([[35.998512, -78.906634], [35.99686, -78.90696], [35.992003, -78.907150]]);
    expect(saved.endpointsFromGeometry(g)).toEqual({
      origin_coords: { lat: 35.998512, lon: -78.906634 },
      destination_coords: { lat: 35.992003, lon: -78.90715 },
    });
    expect(saved.endpointsFromGeometry('')).toBeNull();
    expect(saved.endpointsFromGeometry(undefined)).toBeNull();
  });

  test('saved coordinates reload exactly; invalid ones are dropped', async () => {
    const s = memory();
    const c = { origin_coords: { lat: 27.213065, lon: -80.836356 }, destination_coords: { lat: 27.4956, lon: -81.4409 } };
    await saved.addRoute(s, 'favorite', 'u1', route('1734000000009', 'Okeechobee, FL', 'Sebring, FL', '2026-12-17T00:00:00Z', c));
    expect((await saved.loadList(s, 'favorite', 'u1')).list[0]).toMatchObject(c);
    expect(saved.sanitize(route('1', 'A', 'B', '2026-12-17T00:00:00Z', { origin_coords: { lat: 200, lon: 0 } }))!.origin_coords).toBeUndefined();
  });
});
