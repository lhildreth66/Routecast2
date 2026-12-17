// SIMULATED tests: Overpass responses are hand-built in the Overpass JSON format
// (out tags geom). They are not live OpenStreetMap data.
import {
  skyQuery, parseObstructions, fetchOverpass, skyReport, describe as describeItem, bearingDeg, distanceM,
  cacheKey, cacheGet, cachePut, cacheClear, OVERPASS_HOSTS, TOTAL_BUDGET_MS, CACHE_TTL_MS,
} from '../lib/android/starlink';

const O = { lat: 27.213065, lon: -80.836356 }; // Okeechobee test point
const M_LAT = 1 / 111320;
const M_LON = 1 / (111320 * Math.cos(O.lat * Math.PI / 180));
const at = (north: number, east: number) => ({ lat: O.lat + north * M_LAT, lon: O.lon + east * M_LON });
const square = (north: number, east: number, size: number) => {
  const a = at(north, east), b = at(north, east + size), c = at(north + size, east + size), d = at(north + size, east);
  return [a, b, c, d, a];
};

describe('query', () => {
  test('asks for positions within 75 m at full precision, with a 15 s server limit', () => {
    const q = skyQuery(O.lat, O.lon);
    expect(q).toContain('[timeout:15]');
    expect(q).toContain('around:75,27.213065,-80.836356');
    expect(q).toContain('out tags geom;');
    expect(q).toMatch(/way\[building\].*node\[natural=tree\].*way\[landuse=forest\]/);
  });
  test('backup server is the current private.coffee name, not kumi.systems', () => {
    expect(OVERPASS_HOSTS).toEqual(['https://overpass-api.de/api/interpreter', 'https://overpass.private.coffee/api/interpreter']);
  });
});

describe('distance and compass direction', () => {
  test.each([
    [60, 0, 60, 0, 'N'], [0, 60, 60, 90, 'E'], [-50, 0, 50, 180, 'S'], [0, -30, 30, 270, 'W'],
    [40, 40, 56.6, 45, 'NE'], [-20, 20, 28.3, 135, 'SE'],
  ])('point %s m north, %s m east → %s m at %s° (%s)', (n, e, dist, bear, dir) => {
    const p = at(n as number, e as number);
    expect(distanceM(O, p)).toBeCloseTo(dist as number, 0);
    expect(bearingDeg(O, p)).toBeCloseTo(bear as number, 0);
    const [item] = parseObstructions([{ type: 'node', lat: p.lat, lon: p.lon, tags: { natural: 'tree' } }], O).items;
    expect(item.direction).toBe(dir);
  });
});

describe('extracting buildings and trees', () => {
  test('building outline: distance to its nearest wall, not its centre', () => {
    const { items, skipped } = parseObstructions([{ type: 'way', tags: { building: 'yes' }, geometry: square(15, 15, 20) }], O);
    expect(skipped).toBe(0);
    expect(items[0]).toMatchObject({ kind: 'building', distance_m: 21, direction: 'NE', inside: false });
  });
  test('tree node, named building, and things beyond 75 m left out', () => {
    const { items } = parseObstructions([
      { type: 'node', ...at(-41, 0), tags: { natural: 'tree' } },
      { type: 'way', tags: { building: 'yes', name: 'Camp store' }, geometry: square(-10, -60, 10) },
      { type: 'node', ...at(120, 0), tags: { natural: 'tree' } },
      { type: 'way', tags: { building: 'yes' }, geometry: square(200, 200, 10) },
    ], O);
    expect(items.map(describeItem)).toEqual(['Tree · 41 m S', 'Building (Camp store) · 50 m W']);
  });
  test('standing inside a mapped wooded area says so (distance 0, no direction)', () => {
    const { items } = parseObstructions([{ type: 'way', tags: { natural: 'wood' }, geometry: square(-100, -100, 200) }], O);
    expect(items[0]).toMatchObject({ kind: 'wooded_area', distance_m: 0, inside: true });
    expect(describeItem(items[0])).toBe('Wooded area · this point is inside it');
  });
  test('forest relation uses its member outlines', () => {
    const { items } = parseObstructions([{ type: 'relation', tags: { landuse: 'forest' }, members: [{ geometry: square(30, -10, 20) }] }], O);
    expect(items[0]).toMatchObject({ kind: 'wooded_area', distance_m: 30, direction: 'N' });
  });
  test('records without usable positions are counted, never placed', () => {
    const { items, skipped } = parseObstructions([
      { type: 'way', tags: { building: 'yes' } },
      { type: 'node', lat: 999, lon: 0, tags: { natural: 'tree' } },
      null, 'x',
    ], O);
    expect(items).toEqual([]);
    expect(skipped).toBe(4);
  });
  test('unrelated or negative tags are ignored, not counted as obstructions', () => {
    const { items, skipped } = parseObstructions([
      { type: 'way', tags: { building: 'no' }, geometry: square(5, 5, 5) },
      { type: 'way', tags: { highway: 'service' }, geometry: square(5, 5, 5) },
    ], O);
    expect(items).toEqual([]);
    expect(skipped).toBe(0);
  });
});

describe('fetching within the 20 s budget', () => {
  const ok = { elements: [{ type: 'node', ...at(10, 0), tags: { natural: 'tree' } }] };
  const clock = () => { let t = 0; const now = () => t; return { now, advance: (ms: number) => { t += ms; } }; };

  test('complete answer from the main server', async () => {
    const post = jest.fn().mockResolvedValue(ok);
    const r = await fetchOverpass('q', post);
    expect(r).toMatchObject({ status: 'complete', host: OVERPASS_HOSTS[0] });
    expect(post).toHaveBeenCalledTimes(1);
    expect(post.mock.calls[0][1]).toBe('data=q');
    expect(post.mock.calls[0][2]).toBeLessThanOrEqual(TOTAL_BUDGET_MS);
  });
  test('main server fails: backup answers', async () => {
    const post = jest.fn().mockRejectedValueOnce(new Error('Network Error')).mockResolvedValueOnce(ok);
    expect(await fetchOverpass('q', post)).toMatchObject({ status: 'complete', host: OVERPASS_HOSTS[1] });
  });
  test('partial answer is kept, and replaced by a complete one if the backup has it', async () => {
    const partial = { ...ok, remark: 'runtime error: Query timed out in "query" at line 1 after 15 seconds.' };
    const keep = await fetchOverpass('q', jest.fn().mockResolvedValueOnce(partial).mockRejectedValueOnce(new Error('x')));
    expect(keep).toMatchObject({ status: 'partial', remark: partial.remark });
    const better = await fetchOverpass('q', jest.fn().mockResolvedValueOnce(partial).mockResolvedValueOnce(ok));
    expect(better.status).toBe('complete');
  });
  test.each([
    ['empty body', null], ['HTML error page', '<html>Too Many Requests</html>'], ['no elements', { remark: 'x' }],
    ['element list with garbage', { elements: [null, 5] }],
  ])('malformed answer (%s) from both servers → unavailable (malformed)', async (_l, body) => {
    expect(await fetchOverpass('q', jest.fn().mockResolvedValue(body))).toEqual({ status: 'unavailable', reason: 'malformed' });
  });
  test('client timeouts on both servers → unavailable (timeout)', async () => {
    const t = { code: 'ECONNABORTED', message: 'timeout of 20000ms exceeded' };
    expect(await fetchOverpass('q', jest.fn().mockRejectedValue(t))).toEqual({ status: 'unavailable', reason: 'timeout' });
  });
  test('budget used up by the first server: backup is not tried past 20 s', async () => {
    const c = clock();
    const post = jest.fn().mockImplementation(async () => { c.advance(TOTAL_BUDGET_MS); throw new Error('slow'); });
    expect(await fetchOverpass('q', post, c.now)).toEqual({ status: 'unavailable', reason: 'timeout' });
    expect(post).toHaveBeenCalledTimes(1);
  });
  test('backup gets only the time that is left', async () => {
    const c = clock();
    const post = jest.fn().mockImplementationOnce(async () => { c.advance(12000); throw new Error('x'); }).mockResolvedValueOnce(ok);
    await fetchOverpass('q', post, c.now);
    expect(post.mock.calls[1][2]).toBe(TOTAL_BUDGET_MS - 12000);
  });
});

describe('10-minute cache', () => {
  beforeEach(cacheClear);
  const complete = { status: 'complete' as const, elements: [], host: OVERPASS_HOSTS[0] };
  test('complete answers are reused for 10 minutes, then expire', () => {
    const k = cacheKey(O.lat, O.lon);
    cachePut(k, complete, 1000);
    expect(cacheGet(k, 1000 + CACHE_TTL_MS)?.result).toEqual(complete);
    expect(cacheGet(k, 1000 + CACHE_TTL_MS + 1)).toBeNull();
    expect(cacheGet(k, 1000)).toBeNull(); // expired entry was removed
  });
  test('partial and failed answers are never cached', () => {
    const k = cacheKey(O.lat, O.lon);
    cachePut(k, { status: 'partial', elements: [], remark: 'x', host: OVERPASS_HOSTS[0] }, 0);
    cachePut(k, { status: 'unavailable', reason: 'timeout' }, 0);
    expect(cacheGet(k, 0)).toBeNull();
  });
  test('a different point (more than about 1 m away) is a separate entry; oldest entries drop after 20', () => {
    cachePut(cacheKey(O.lat, O.lon), complete, 0);
    expect(cacheGet(cacheKey(O.lat + 0.00002, O.lon), 0)).toBeNull();
    for (let i = 1; i <= 20; i++) cachePut(cacheKey(O.lat + i * 0.001, O.lon), complete, 0);
    expect(cacheGet(cacheKey(O.lat, O.lon), 0)).toBeNull();
    expect(cacheGet(cacheKey(O.lat + 0.02, O.lon), 0)).not.toBeNull();
  });
});

describe('what the screen says', () => {
  const NEVER = /guarantee|clear view confirmed|will work|\d+\s?%|visibility (is )?(good|clear)/i;
  const tree = { type: 'node', ...at(-41, 0), tags: { natural: 'tree' } };
  test.each([
    ['found', { status: 'complete', elements: [tree], host: '' }, /1 mapped obstruction within 75 m/],
    ['none_mapped', { status: 'complete', elements: [], host: '' }, /No trees or buildings are mapped within 75 m.*still unknown/],
    ['incomplete', { status: 'partial', elements: [tree], remark: 'timed out', host: '' }, /incomplete data\. Showing what loaded/],
    ['incomplete', { status: 'complete', elements: [{ type: 'way', tags: { building: 'yes' } }], host: '' }, /no usable position/],
    ['unavailable', { status: 'unavailable', reason: 'timeout' }, /did not answer within 20 seconds/],
    ['unavailable', { status: 'unavailable', reason: 'malformed' }, /could not read/],
    ['unavailable', { status: 'unavailable', reason: 'error' }, /unavailable right now/],
  ])('%s', (state, result, text) => {
    const r = skyReport(result as any, O);
    expect(r.state).toBe(state);
    expect(r.headline).toMatch(text as RegExp);
    expect(`${r.headline} ${r.note}`).not.toMatch(NEVER);
    if (state !== 'unavailable') expect(r.note).toMatch(/cannot confirm a clear view of the sky or Starlink service/);
    else expect(r.headline).toMatch(/sky checklist/);
  });
});

// ─── Screen (simulated Overpass answers) ──────────────────────────────────────
import React from 'react';
import renderer, { act } from 'react-test-renderer';
import { Text, TouchableOpacity } from 'react-native';
import axios from 'axios';

jest.mock('axios', () => ({ post: jest.fn() }));
jest.mock('../lib/useLocationSearch', () => ({ useLocationSearch: () => ({ lat: '27.213065', lon: '-80.836356' }) }));
jest.mock('../lib/components/LocationSearchBox', () => () => null);
jest.mock('../lib/android/ui', () => {
  const { Text: T, TouchableOpacity: B, View } = require('react-native');
  const R = require('react');
  return {
    Page: ({ children }: any) => R.createElement(View, null, children),
    Button: ({ label, onPress, disabled }: any) => R.createElement(B, { onPress, disabled, accessibilityLabel: label }, R.createElement(T, null, label)),
    s: {},
  };
});

describe('Android Connectivity screen, Starlink tab', () => {
  const Connections = require('../lib/android/Connections').default;
  const press = async (t: renderer.ReactTestRenderer, label: string) => {
    const b = t.root.findAllByType(TouchableOpacity).find(x => x.props.accessibilityLabel === label ||
      x.findAllByType(Text).some(n => n.props.children === label));
    await act(async () => { await b!.props.onPress(); });
  };
  const words = (t: renderer.ReactTestRenderer) => t.root.findAllByType(Text).map(n => [].concat(n.props.children).join('')).join(' | ');
  beforeEach(() => { cacheClear(); jest.mocked(axios.post).mockReset(); });

  test('shows each mapped obstruction with distance and direction; manual checklist stays', async () => {
    jest.mocked(axios.post).mockResolvedValueOnce({ data: { elements: [
      { type: 'node', ...at(-41, 0), tags: { natural: 'tree' } },
      { type: 'way', tags: { building: 'yes' }, geometry: square(15, 15, 20) },
    ] } });
    let t!: renderer.ReactTestRenderer;
    await act(async () => { t = renderer.create(<Connections />); });
    await press(t, 'Starlink');
    await press(t, 'Check nearby trees and buildings');
    const out = words(t);
    expect(out).toContain('2 mapped obstructions within 75 m');
    expect(out).toContain('Building · 21 m NE');
    expect(out).toContain('Tree · 41 m S');
    expect(out).toContain('Inspect the sky from dish height');
    expect(axios.post).toHaveBeenCalledWith(OVERPASS_HOSTS[0], expect.stringContaining('out%20tags%20geom'),
      expect.objectContaining({ timeout: TOTAL_BUDGET_MS }));
    act(() => t.unmount());
  });

  test('second check within 10 minutes uses the cache; "Check again" refreshes', async () => {
    jest.mocked(axios.post).mockResolvedValue({ data: { elements: [] } });
    let t!: renderer.ReactTestRenderer;
    await act(async () => { t = renderer.create(<Connections />); });
    await press(t, 'Starlink');
    await press(t, 'Check nearby trees and buildings');
    await press(t, 'Check nearby trees and buildings');
    expect(axios.post).toHaveBeenCalledTimes(1);
    expect(words(t)).toContain('kept for 10 minutes');
    await press(t, 'Check again');
    expect(axios.post).toHaveBeenCalledTimes(2);
    act(() => t.unmount());
  });

  test('both servers failing reads as unavailable, never as "no obstructions"', async () => {
    jest.mocked(axios.post).mockRejectedValue({ message: 'Network Error' });
    let t!: renderer.ReactTestRenderer;
    await act(async () => { t = renderer.create(<Connections />); });
    await press(t, 'Starlink');
    await press(t, 'Check nearby trees and buildings');
    expect(words(t)).toContain('The map service is unavailable right now');
    expect(words(t)).not.toMatch(/No trees or buildings are mapped|No mapped obstacles/);
    act(() => t.unmount());
  });
});
