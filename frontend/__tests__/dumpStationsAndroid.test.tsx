// SIMULATED tests: responses below are hand-built to match the production response shape
// (backend main, DumpStationResponse). They are not live production data.
import React from 'react';
import renderer, { act } from 'react-test-renderer';
import { TouchableOpacity, TextInput, Platform } from 'react-native';
import axios from 'axios';
import { parseRadius, stationView, outcomeFromResponse, outcomeFromError, SEARCH_TIMEOUT_MS, NOT_VERIFIED } from '../lib/android/dumpStations';

jest.mock('axios', () => ({ post: jest.fn() }));
jest.mock('expo-router', () => ({ useRouter: () => ({}) }));
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
jest.mock('react-native-safe-area-context', () => ({ SafeAreaView: 'View' }));
jest.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ accessToken: 't', user: { user_id: 'u1' } }) }));
jest.mock('../lib/apiConfig', () => ({ buildUrl: (p: string) => p }));
jest.mock('../lib/components/LocationSearchBox', () => () => null);
jest.mock('../lib/components/InfoBanner', () => () => null);
jest.mock('../lib/useLocationSearch', () => ({ useLocationSearch: () => ({ lat: '27.213065', lon: '-80.836356' }) }));

const OKEECHOBEE = { latitude: 27.213065, longitude: -80.836356 };
// Shape of a production station when OSM has no fee, hours, water or type tags.
const untagged = { name: 'Dump Station', type: 'Standalone', distance_miles: 8.4, latitude: 27.24, longitude: -80.83,
  description: 'RV dump station at Dump Station', has_potable_water: false, is_free: false, cost: '$5-10 (typical)',
  hours: 'Open 24 hours', restrictions: [], access: 'easy', rating: 3.5 };
const tagged = { ...untagged, name: 'County Park Dump', type: 'RV Park', is_free: true, cost: 'Free', has_potable_water: true,
  hours: 'Mo-Su 07:00-19:00', restrictions: ['Customers only'], distance_miles: 3.1 };

describe('radius validation', () => {
  test.each([['10', 10], ['20', 20], ['150', 150], ['1', 1], [' 50 ', 50]])('accepts %s', (t, m) => {
    expect(parseRadius(t as string)).toEqual({ ok: true, miles: m });
  });
  test.each(['0', '151', '500', '-10', '12.5', '10mi', '', 'abc'])('rejects %s without changing it', t => {
    const r = parseRadius(t);
    expect(r.ok).toBe(false);
  });
});

describe('only verified station details are shown', () => {
  test('untagged station: no invented price, hours, water answer, type or rating', () => {
    expect(stationView(untagged)).toEqual({ type: 'Type not verified', cost: NOT_VERIFIED, hours: NOT_VERIFIED,
      water: NOT_VERIFIED, showWaterBadge: false, showFreeBadge: false });
  });
  test('tagged values from the map data are preserved', () => {
    expect(stationView(tagged)).toEqual({ type: 'RV Park', cost: 'Free', hours: 'Mo-Su 07:00-19:00',
      water: 'Yes, fresh water fill is mapped here', showWaterBadge: true, showFreeBadge: true });
    expect(stationView({ ...untagged, cost: '$10' }).cost).toBe('$10');
  });
});

describe('search outcomes (simulated responses)', () => {
  test('stations returned: shown as results', () => {
    expect(outcomeFromResponse({ stations: [tagged, untagged] }, 20)).toEqual({ kind: 'results', stations: [tagged, untagged] });
  });
  test('empty successful search: honest no-results message, not proof of none', () => {
    const o = outcomeFromResponse({ stations: [] }, 10);
    expect(o.kind).toBe('no_results');
    expect((o as any).message).toMatch(/No dump stations are mapped within 10 miles/);
    expect((o as any).message).toMatch(/not mean there are no dump stations/);
  });
  test('20 results at 150 miles: flagged as possibly incomplete', () => {
    const o = outcomeFromResponse({ stations: Array(20).fill(untagged) }, 150) as any;
    expect(o.kind).toBe('results');
    expect(o.note).toMatch(/nearest 20\. More may exist within 150 miles/);
  });
  test('unreadable success body is a server error, not "none"', () => {
    expect(outcomeFromResponse('<html>', 20).kind).toBe('server_error');
    expect(outcomeFromResponse({ detail: 'x' }, 20).kind).toBe('server_error');
  });
  test.each([
    ['HTTP 500 (the Okeechobee 20-mile failure)', { response: { status: 500, data: 'Internal Server Error' } }, 'server_error', /server error \(HTTP 500\)/],
    ['HTTP 503 data unavailable', { response: { status: 503, data: { detail: 'Dump station data service temporarily unavailable.' } } }, 'unavailable', /temporarily unavailable/],
    ['30 s client timeout', { code: 'ECONNABORTED', message: 'timeout of 30000ms exceeded' }, 'timeout', /timed out after 30 seconds/],
    ['no connection', { message: 'Network Error' }, 'network', /No connection/],
    ['422 rejected', { response: { status: 422, data: {} } }, 'rejected', /could not use this location or radius/],
  ])('%s', (_l, err, kind, text) => {
    const o = outcomeFromError(err) as any;
    expect(o.kind).toBe(kind);
    expect(o.message).toMatch(text as RegExp);
    if (kind !== 'rejected') expect(o.message).toMatch(/does not mean there are no dump stations nearby/);
  });
  test('401/403 still go to the existing subscription message', () => {
    expect(outcomeFromError({ response: { status: 403 } }).kind).toBe('entitlement');
  });
});

describe('Android screen (simulated responses at Okeechobee)', () => {
  // The screen reads Platform.OS when it loads, so select Android before loading it.
  const originalOS = Platform.OS;
  (Platform as any).OS = 'android';
  const Dump = require('../app/dump-station').default;
  afterAll(() => { (Platform as any).OS = originalOS; });
  const render = async () => { let t!: renderer.ReactTestRenderer; await act(async () => { t = renderer.create(<Dump />); }); return t; };
  const search = async (t: renderer.ReactTestRenderer) => {
    const button = t.root.findAllByType(TouchableOpacity).find(b => b.props.onPress?.name === 'searchDumpStations');
    await act(async () => { await button!.props.onPress(); });
  };
  const setRadius = async (t: renderer.ReactTestRenderer, v: string) => {
    await act(async () => { t.root.findByType(TextInput).props.onChangeText(v); });
  };
  const textOf = (t: renderer.ReactTestRenderer) => JSON.stringify(t.toJSON());
  beforeEach(() => jest.mocked(axios.post).mockReset());

  test.each([[10], [20], [150]])('radius %s mi is sent unchanged with a 30 s timeout', async miles => {
    jest.mocked(axios.post).mockResolvedValueOnce({ data: { stations: [tagged] } });
    const t = await render(); await setRadius(t, String(miles)); await search(t);
    expect(axios.post).toHaveBeenCalledWith('dump-stations/search',
      { ...OKEECHOBEE, radius_miles: miles, subscription_id: 't' }, { timeout: SEARCH_TIMEOUT_MS });
    act(() => t.unmount());
  });

  test('out-of-range radius is refused and nothing is sent', async () => {
    const t = await render(); await setRadius(t, '200'); await search(t);
    expect(axios.post).not.toHaveBeenCalled();
    expect(textOf(t)).toContain('from 1 to 150 miles');
    act(() => t.unmount());
  });

  test('HTTP 500 shows a server error, never "no dump stations found"', async () => {
    jest.mocked(axios.post).mockRejectedValueOnce({ response: { status: 500, data: 'Internal Server Error' } });
    const t = await render(); await setRadius(t, '20'); await search(t);
    expect(textOf(t)).toContain('HTTP 500');
    expect(textOf(t)).not.toMatch(/No dump stations (found|are mapped)/);
    act(() => t.unmount());
  });

  test('untagged station card shows no rating, price, hours or water answer that the data lacks', async () => {
    jest.mocked(axios.post).mockResolvedValueOnce({ data: { stations: [untagged] } });
    const t = await render(); await setRadius(t, '10'); await search(t);
    const card = t.root.findAllByType(TouchableOpacity).find(b => b.props.onPress?.toString().includes('toggleStationExpand'));
    await act(async () => { card!.props.onPress(); });
    const out = textOf(t);
    expect(out).not.toContain('3.5');
    expect(out).not.toContain('$5-10');
    expect(out).not.toContain('Open 24 hours');
    expect(out).not.toMatch(/"No"/);
    expect(out).toContain('Not verified');
    expect(out).toContain('Navigate with Google Maps');
    act(() => t.unmount());
  });
});
