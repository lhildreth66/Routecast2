import React from 'react';
import renderer from 'react-test-renderer';
import {
  loadWh, batteryWh, dailyLoads, dutyFromPercent, bankOf, solarWh, runtimeDays, upgrades, measuredOr, INVERTER_EFF, SYSTEM_LOSS,
} from '../lib/android/solarCalc';

jest.mock('axios', () => ({ get: jest.fn(), post: jest.fn() }));
jest.mock('expo-router', () => ({ useRouter: () => ({ back: jest.fn() }) }));
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
jest.mock('react-native-safe-area-context', () => ({ SafeAreaView: 'View', useSafeAreaInsets: () => ({ top: 0, bottom: 0 }) }));
jest.mock('../lib/components/LocationSearchBox', () => () => null);
jest.mock('../lib/components/AndroidGpsText', () => () => null);
jest.mock('../lib/apiConfig', () => ({ buildUrl: (p: string) => p }));
jest.mock('../lib/useLocationSearch', () => ({ useLocationSearch: () => ({ lat: '', lon: '' }) }));

describe('loads', () => {
  test('inverter efficiency applies to AC loads only', () => {
    const microwave = { watts: 1000, hours: 0, minutes: 10, ac: true };
    const lights = { watts: 20, hours: 5, minutes: 0, ac: false };
    expect(loadWh(microwave)).toBeCloseTo(166.667, 2);
    expect(batteryWh(microwave)).toBeCloseTo(166.667 / INVERTER_EFF, 2);
    expect(batteryWh(lights)).toBe(100);
    const d = dailyLoads([microwave, lights]);
    expect(d.dcWh).toBe(100);
    expect(d.acWh).toBeCloseTo(166.667, 2);
    expect(d.drawWh).toBeCloseTo(100 + 166.667 / 0.92, 2);
    expect(d.inverterLossWh).toBeCloseTo(166.667 / 0.92 - 166.667, 2);
  });
  test('fridge duty cycle scales running watts; bad duty is invalid, not 100%', () => {
    expect(loadWh({ watts: 50, hours: 24, minutes: 0, ac: false, duty: 0.5 })).toBe(600);
    expect(dutyFromPercent('40')).toBe(0.4);
    for (const bad of ['', '0', '101', '-5', 'abc']) expect(dutyFromPercent(bad)).toBeNaN();
  });
});

describe('battery bank wiring', () => {
  test('two 12 V batteries in series for 24 V hold 2400 Wh, not 4800', () => {
    expect(bankOf(2, 100, 12, 24)).toEqual({ ok: true, series: 2, parallel: 1, totalWh: 2400, bankAh: 100 });
  });
  test('parallel 12 V bank and 6 V series-parallel bank', () => {
    expect(bankOf(2, 100, 12, 12)).toEqual({ ok: true, series: 1, parallel: 2, totalWh: 2400, bankAh: 200 });
    expect(bankOf(4, 225, 6, 12)).toEqual({ ok: true, series: 2, parallel: 2, totalWh: 5400, bankAh: 450 });
    expect(bankOf(4, 100, 6, 24)).toEqual({ ok: true, series: 4, parallel: 1, totalWh: 2400, bankAh: 100 });
  });
  test('impossible wiring is reported in plain words', () => {
    expect(bankOf(3, 100, 12, 24)).toMatchObject({ ok: false, error: expect.stringContaining('groups of 2 in series') });
    expect(bankOf(1, 100, 24, 12)).toMatchObject({ ok: false, error: 'A 24 V battery cannot make a 12 V system.' });
    expect(bankOf(1, 100, 6, 12)).toMatchObject({ ok: false });
    expect(bankOf(2, 0, 12, 12)).toMatchObject({ ok: false, error: expect.stringContaining('amp-hour') });
  });
});

describe('production, runtime and upgrades', () => {
  test('solar production uses rated watts × sun hours × losses', () => {
    expect(solarWh(400, 5)).toBeCloseTo(400 * 5 * SYSTEM_LOSS);
    expect(solarWh(400, 0)).toBe(0);
  });
  test('runtime with and without sun', () => {
    expect(runtimeDays(2040, 760).noSun).toBeCloseTo(2.684, 3);
    expect(runtimeDays(2040, 760, 500).withSun).toBeCloseTo(2040 / 260, 3);
    expect(runtimeDays(2040, 760, 800).withSun).toBeNull();
    expect(runtimeDays(2040, 0).noSun).toBe(Infinity);
  });
  test('upgrades round batteries to whole series strings and never invent panel sizes', () => {
    const base = { drawWh: 1000, solarWhDay: 600, sunHours: 5, panelWatts: 200, panels: 1, series: 2, batteryVolts: 12, ahEach: 100, dod: 0.85, count: 2 };
    expect(upgrades(base)).toMatchObject({ extraWatts: 104, panelsToAdd: 1, panelsNeeded: 2, batteriesFor2Days: 2, stringsFor2Days: 1 });
    expect(upgrades({ ...base, drawWh: 2100 }).batteriesFor2Days).toBe(6);
    expect(upgrades({ ...base, panelWatts: 0 })).toMatchObject({ panelsNeeded: null, panelsToAdd: 0 });
    expect(upgrades({ ...base, sunHours: 0 })).toMatchObject({ panelsNeeded: null, extraWatts: 0 });
  });
  test('a measured value replaces the estimate; blank or zero does not', () => {
    expect(measuredOr('850', 760)).toEqual({ value: 850, measured: true });
    expect(measuredOr('', 760)).toEqual({ value: 760, measured: false });
    expect(measuredOr('0', 760)).toEqual({ value: 760, measured: false });
  });
});

const flat = (c: any): string => Array.isArray(c) ? c.map(flat).join('') : typeof c === 'string' || typeof c === 'number' ? String(c) : '';

export function screen(Screen: any) {
  const RN = require('react-native');
  const { act, create } = require('react-test-renderer');
  let tree!: renderer.ReactTestRenderer;
  act(() => { tree = create(React.createElement(Screen)); });
  const text = () => tree.root.findAllByType(RN.Text).map((t: any) => flat(t.props.children)).join('\n');
  const byLabel = (label: string) => tree.root.findAll((n: any) => n.props?.accessibilityLabel === label &&
    (typeof n.props.onPress === 'function' || typeof n.props.onChangeText === 'function'))[0];
  const press = (label: string) => act(() => { byLabel(label).props.onPress(); });
  const type = (label: string, v: string) => act(() => { byLabel(label).props.onChangeText(v); });
  const calculate = async () => {
    const b = tree.root.findAllByType(RN.TouchableOpacity).find((x: any) => x.findAllByType(RN.Text).some((t: any) => t.props.children === 'Calculate'));
    await act(async () => { await b!.props.onPress(); });
  };
  const unmount = () => act(() => tree.unmount());
  const pressText = (label: string) => {
    const b = tree.root.findAllByType(RN.TouchableOpacity).find((x: any) => x.findAllByType(RN.Text).some((t: any) => flat(t.props.children) === label));
    act(() => { b!.props.onPress(); });
  };
  const inputWhere = (pred: (p: any) => boolean) => tree.root.findAllByType(RN.TextInput).find((i: any) => pred(i.props));
  return { tree, text, press, type, calculate, unmount, pressText, inputWhere, act };
}

let AndroidScreen: any;
beforeAll(() => {
  require('react-native').Platform.OS = 'android';
  AndroidScreen = require('../app/solar-forecast').default;
});

describe('Solar screen (Android)', () => {
  test('defaults: DC loads carry no inverter loss and the fridge uses its run time', async () => {
    const s = screen(AndroidScreen);
    expect(s.text()).toContain('Estimated battery use: 760 Wh/day · DC 760 Wh + AC 0 Wh');
    expect(s.text()).toContain('Wiring: 1 in series × 2 parallel strings = 12 V, 200 Ah bank.');
    await s.calculate();
    const t = s.text();
    expect(t).toContain('Usable capacity');
    expect(t).toContain('2040 Wh');
    expect(t).toContain('Inverter loss is counted in daily use for AC loads only');
    expect(t).not.toContain('Effective AC capacity');
    expect(t).toContain('2.7');           // 2040 / 760 days without sun
    expect(t).toContain('· Estimated');
    expect(t).toContain('Clear-sky estimate');
    expect(t).not.toMatch(/comfortably handle/);
    s.unmount();
  });

  test('marking a load AC adds only its inverter loss', () => {
    const s = screen(AndroidScreen);
    s.press('Phone DC from battery'); // already DC; no change
    s.press('Phone AC through inverter');
    expect(s.text()).toContain('DC 730 Wh + AC 30 Wh + 3 Wh inverter loss');
    s.unmount();
  });

  test('24 V bank of two 12 V batteries is 2400 Wh, and an odd count is refused', async () => {
    const s = screen(AndroidScreen);
    s.pressText('24V');
    expect(s.text()).toContain('Wiring: 2 in series = 24 V, 100 Ah bank.');
    expect(s.text()).toContain('Total: 2400 Wh');
    s.press('Each battery 24 volts');
    expect(s.text()).toContain('Wiring: 1 in series × 2 parallel strings = 24 V, 200 Ah bank.');
    s.press('Each battery 6 volts');
    await s.calculate();
    expect(s.text()).toContain('groups of 4 in series. 2 cannot be split evenly.');
    expect(s.text()).toContain('Results are hidden until this is fixed.');
    expect(s.text()).not.toContain('Usable capacity');
    s.unmount();
  });

  test('fridge run time is editable and a blank value blocks results', async () => {
    const s = screen(AndroidScreen);
    s.type('Fridge run time percent', '40');
    expect(s.text()).toContain('Estimated battery use: 640 Wh/day');
    s.type('Fridge run time percent', '');
    await s.calculate();
    expect(s.text()).toContain('Enter the fridge run time as a percent from 1 to 100.');
    expect(s.text()).not.toContain('Estimated battery use');
    s.unmount();
  });

  test('measured values replace estimates and are labelled', async () => {
    const s = screen(AndroidScreen);
    s.type('Measured daily use in watt-hours', '1020');
    s.type('Measured daily solar in watt-hours', '510');
    await s.calculate();
    const t = s.text();
    expect(t).toContain('· Measured');
    expect(t).toContain('Deficit: -510 Wh/day');
    expect(t).toContain('the usable battery lasts about 4.0 days');
    expect(t).toContain('2.0');            // 2040 / 1020 days without sun
    s.unmount();
  });

  test('blank panel watts does not fall back to an invented 200 W panel', async () => {
    const s = screen(AndroidScreen);
    const panel = s.inputWhere(p => p.placeholder === '200' && p.value === '200')!;
    s.act(() => panel.props.onChangeText(''));
    await s.calculate();
    expect(s.text()).toContain('Enter the watts per panel to see panel sizing.');
    s.unmount();
  });
});

