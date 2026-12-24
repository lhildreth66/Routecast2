import React from 'react';
import renderer, { act } from 'react-test-renderer';
import { TextInput, TouchableOpacity, Text } from 'react-native';
import axios from 'axios';
import {
  parseForecast, directionShift, nightWindow, overnightGusts, exposure, awningAdvice, gustBand, angleBetween,
} from '../lib/android/windShelter';

jest.mock('axios', () => ({ get: jest.fn(), post: jest.fn() }));
jest.mock('expo-router', () => ({ router: { canGoBack: () => false, back: jest.fn(), replace: jest.fn() }, useRouter: () => ({}) }));
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
jest.mock('react-native-safe-area-context', () => ({ SafeAreaView: 'View', useSafeAreaInsets: () => ({ top: 0, bottom: 0 }) }));
jest.mock('../lib/components/LocationSearchBox', () => () => null);
jest.mock('../lib/useLocationSearch', () => ({ useLocationSearch: () => ({ lat: '27.2', lon: '-80.8' }) }));

const HOUR = 3600000;
// 3 PM local on the phone's clock, so tonight is 8 PM to 8 AM.
const NOW = new Date(2026, 11, 17, 15, 20).getTime();
const TOP = new Date(2026, 11, 17, 15, 0).getTime();
const iso = (ms: number) => new Date(ms).toISOString();
const rows = (list: [number, number, number | null][]) => list.map(([h, len, value]) => ({ validTime: iso(TOP + h * HOUR) + '/PT' + len + 'H', value }));
const kmh = (mph: number) => mph * 1.609344;

function grid({ dir = [[0, 25, 270]] as [number, number, number | null][], speed = [[0, 25, kmh(12)]] as [number, number, number | null][],
  gust = [[0, 25, kmh(20)]] as [number, number, number | null][], updateTime = '2026-12-17T19:05:00+00:00' } = {}) {
  return {
    updateTime,
    windDirection: { uom: 'wmoUnit:degree_(angle)', values: rows(dir) },
    windSpeed: { uom: 'wmoUnit:km_h-1', values: rows(speed) },
    windGust: { uom: 'wmoUnit:km_h-1', values: rows(gust) },
  };
}

describe('forecast parsing', () => {
  test('converts units, keeps sustained and gusts separate, and expands multi-hour periods', () => {
    const f = parseForecast(grid({ speed: [[0, 3, kmh(12)], [3, 22, kmh(18)]] }), NOW);
    expect(f.hours).toHaveLength(25);
    expect(f.hours[0]).toEqual({ at: TOP, sustained: 12, gust: 20, direction: 270 });
    expect(f.hours[2].sustained).toBe(12);
    expect(f.hours[3].sustained).toBe(18);
    expect(f.updated).toBe(Date.parse('2026-12-17T19:05:00+00:00'));
  });
  test('missing or badly labelled values stay missing instead of becoming zero', () => {
    const g: any = grid({ gust: [[0, 25, null]] });
    g.windSpeed.uom = 'unknown';
    g.updateTime = 'not a date';
    const f = parseForecast(g, NOW);
    expect(f.hours[0]).toEqual({ at: TOP, direction: 270 });
    expect(f.updated).toBeUndefined();
    expect(parseForecast(null, NOW).hours.every(h => Object.keys(h).length === 1)).toBe(true);
  });
  test('calm is kept as 0, not treated as missing', () => {
    expect(parseForecast(grid({ gust: [[0, 25, 0]] }), NOW).hours[0].gust).toBe(0);
  });
});

describe('direction changes', () => {
  test('reports the first turn of 45 degrees or more within 12 hours', () => {
    const f = parseForecast(grid({ dir: [[0, 5, 270], [5, 20, 330]] }), NOW);
    expect(directionShift(f.hours, 270)).toEqual({ at: TOP + 5 * HOUR, to: 330 });
  });
  test('ignores small turns, turns after 12 hours, and light-wind hours', () => {
    expect(directionShift(parseForecast(grid({ dir: [[0, 5, 270], [5, 20, 300]] }), NOW).hours, 270)).toBeNull();
    expect(directionShift(parseForecast(grid({ dir: [[0, 13, 270], [13, 12, 90]] }), NOW).hours, 270)).toBeNull();
    const light = parseForecast(grid({ dir: [[0, 2, 270], [2, 23, 90]], speed: [[0, 2, kmh(10)], [2, 23, kmh(3)]] }), NOW);
    expect(directionShift(light.hours, 270)).toBeNull();
  });
  test('measures across north correctly', () => {
    expect(angleBetween(350, 20)).toBe(30);
    expect(directionShift(parseForecast(grid({ dir: [[0, 4, 350], [4, 21, 20]] }), NOW).hours, 350)).toBeNull();
  });
});

describe('overnight gusts', () => {
  test('night window follows the phone clock', () => {
    expect(nightWindow(NOW)).toEqual({ start: new Date(2026, 11, 17, 20).getTime(), end: new Date(2026, 11, 18, 8).getTime() });
    const late = new Date(2026, 11, 17, 22, 10).getTime();
    expect(nightWindow(late)).toEqual({ start: late, end: new Date(2026, 11, 18, 8).getTime() });
    const early = new Date(2026, 11, 17, 2, 0).getTime();
    expect(nightWindow(early)).toEqual({ start: early, end: new Date(2026, 11, 17, 8).getTime() });
  });
  test('flags a rise of 10 mph or more over the current gust', () => {
    const f = parseForecast(grid({ gust: [[0, 7, kmh(20)], [7, 3, kmh(32)], [10, 15, kmh(24)]] }), NOW);
    expect(overnightGusts(f.hours, NOW, 20)).toEqual({ at: TOP + 7 * HOUR, gust: 32, rise: 12, increasing: true });
  });
  test('does not flag a smaller rise, and does not invent a rise without a current gust', () => {
    const f = parseForecast(grid({ gust: [[0, 7, kmh(20)], [7, 18, kmh(25)]] }), NOW);
    expect(overnightGusts(f.hours, NOW, 20)).toMatchObject({ gust: 25, rise: 5, increasing: false });
    expect(overnightGusts(f.hours, NOW, undefined)).toMatchObject({ gust: 25, rise: undefined, increasing: false });
    expect(overnightGusts(parseForecast(grid({ gust: [[0, 25, null]] }), NOW).hours, NOW, 20)).toBeNull();
  });
  test('daytime gusts are not counted as overnight', () => {
    const f = parseForecast(grid({ gust: [[0, 3, kmh(40)], [3, 22, kmh(18)]] }), NOW);
    expect(overnightGusts(f.hours, NOW, 20)).toMatchObject({ gust: 18 });
  });
});

describe('orientation and awning', () => {
  test('windward and leeward sides follow the RV heading', () => {
    expect(exposure(270, 270)).toEqual({ windward: 'front', leeward: 'rear', broadside: false });
    expect(exposure(270, 180)).toEqual({ windward: 'right', leeward: 'left', broadside: true });
    expect(exposure(270, 0)).toEqual({ windward: 'left', leeward: 'right', broadside: true });
    expect(exposure(270, 90)).toEqual({ windward: 'rear', leeward: 'front', broadside: false });
    expect(exposure(10, 350).windward).toBe('front');
  });
  test('gust bands match the existing RouteCast thresholds', () => {
    expect([gustBand(14.9), gustBand(15), gustBand(34.9), gustBand(35)]).toEqual(['Low', 'Moderate', 'Moderate', 'High']);
  });
  test('awning advice never calls the awning safe and always points to the manufacturer limit', () => {
    const all = [undefined, 5, 20, 40].flatMap(g => [null, 'windward', 'leeward'].map(side => awningAdvice(g, side as any).join(' ')));
    for (const text of all) {
      expect(text).not.toMatch(/\bsafe\b/i);
      expect(text).toMatch(/manufacturer's wind limit/);
    }
    expect(awningAdvice(40, null)[0]).toMatch(/^Retract the awning/);
    expect(awningAdvice(20, 'windward').join(' ')).toMatch(/awning side faces the wind/);
  });
});

describe('Wind Shelter screen (Android)', () => {
  let tree: renderer.ReactTestRenderer;
  let Wind: any;
  beforeAll(() => {
    jest.useFakeTimers({ now: NOW, doNotFake: ['nextTick', 'setImmediate'] });
    Wind = require('../lib/android/Wind').default;
  });
  afterAll(() => jest.useRealTimers());
  afterEach(() => { act(() => tree?.unmount()); jest.clearAllMocks(); });
  const flat = (c: any): string => Array.isArray(c) ? c.map(flat).join('') : typeof c === 'string' || typeof c === 'number' ? String(c) : '';
  const text = () => tree.root.findAllByType(Text).map(t => flat(t.props.children)).join('\n') + '\n' +
    tree.root.findAll(n => typeof n.props?.accessibilityLabel === 'string').map(n => n.props.accessibilityLabel).join('\n');
  const input = (label: string) => tree.root.findAllByType(TextInput).find(t => t.props.accessibilityLabel === label)!;
  async function lookup(g: any) {
    (axios.get as jest.Mock)
      .mockResolvedValueOnce({ data: { properties: { forecastGridData: 'https://api.weather.gov/gridpoints/MLB/1,2' } } })
      .mockImplementationOnce(async () => { if (g instanceof Error) throw g; return { data: { properties: g } }; });
    act(() => { tree = renderer.create(<Wind/>); });
    const button = tree.root.findAllByType(TouchableOpacity).find(b => b.findAllByType(Text).some(t => t.props.children === 'Look up local wind'));
    await act(async () => { await button!.props.onPress(); });
  }

  test('shows sustained and gusts separately, update time, orientation, sides, diagram and awning', async () => {
    await lookup(grid());
    const t = text();
    expect(t).toContain('Sustained 12 mph · gusts 20 mph');
    expect(t).toContain('NWS forecast updated');
    expect(t).toContain('Point the nose toward W (270°), into the wind.');
    expect(t).toContain('windward side is the front (nose)');
    expect(t).toContain('leeward side is the rear');
    expect(t).toContain('Diagram: wind from W (270°); suggested RV nose toward W (270°)');
    expect(t).toContain('Consider retracting the awning');
    expect(t).toContain('No direction change of 45° or more');
    expect(t).toContain('no shelter or wind reduction is assumed');
    expect(t).toContain('does not establish safe parking conditions');
    expect(t).not.toMatch(/sheltered|is safe|safe to park|guarantee/i);
  });

  test('reports a forecast direction change and an overnight gust rise', async () => {
    await lookup(grid({ dir: [[0, 4, 270], [4, 21, 340]], gust: [[0, 7, kmh(20)], [7, 18, kmh(33)]] }));
    const t = text();
    expect(t).toContain('Wind is forecast to turn to NNW (340°)');
    expect(t).toContain('Gusts are forecast to rise to 33 mph overnight');
    expect(t).toContain('13 mph above now');
  });

  test('your heading shows the windward side and awning exposure', async () => {
    await lookup(grid());
    act(() => input("Your RV's nose points (0–360°, optional)").props.onChangeText('180'));
    const t = text();
    expect(t).toContain('Windward side: passenger side (right). Leeward side: driver');
    expect(t).toContain('The long side of the RV faces the wind.');
    expect(t).toContain('the awning side faces the wind');
    expect(t).toContain('Assumes the awning is on the passenger side');
    expect(t).toContain('your RV nose toward S (180°)');
  });

  test('missing gusts are labelled as unavailable, not zero', async () => {
    await lookup(grid({ gust: [[0, 25, null]] }));
    const t = text();
    expect(t).toContain('gusts not available');
    expect(t).toContain('missing some values for this hour');
    expect(t).toContain('No gust value is available');
  });

  test('a failed forecast says it is unavailable and still allows manual entry', async () => {
    await lookup(new Error('timeout'));
    expect(text()).toContain('The NWS forecast is unavailable right now');
    act(() => input('Wind from (0–360°)').props.onChangeText('90'));
    act(() => input('Sustained wind (mph)').props.onChangeText('8'));
    const t = text();
    expect(t).toContain('Manual entry.');
    expect(t).toContain('Point the nose toward E (90°)');
    expect(t).not.toContain('Next hours (NWS forecast)');
  });

  test('editing values hides the forecast trend so it cannot be mismatched', async () => {
    await lookup(grid());
    act(() => input('Sustained wind (mph)').props.onChangeText('25'));
    const t = text();
    expect(t).toContain('forecast trend is hidden');
    expect(t).not.toContain('Next hours (NWS forecast)');
  });

  test('invalid entries show a plain message instead of guidance', async () => {
    await lookup(grid());
    act(() => input('Wind from (0–360°)').props.onChangeText('400'));
    expect(text()).toContain('Enter a wind direction from 0 to 360');
    expect(text()).not.toContain('Suggested orientation');
  });
});
