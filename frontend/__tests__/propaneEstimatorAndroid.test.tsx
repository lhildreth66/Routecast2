import React from 'react';
import renderer, { act } from 'react-test-renderer';
import { Platform, Text, TextInput, TouchableOpacity } from 'react-native';
import {
  tankGal, tanksTotal, furnaceGal, applianceGal, burnerGal, daysRemaining, toGal, NEW_TANK, Tank,
} from '../lib/android/propaneCalc';
import { calcPropane } from '../app/hooks/usePropaneUsage';

jest.mock('expo-router', () => ({ router: { canGoBack: () => false, back: jest.fn(), replace: jest.fn() } }));
jest.mock('@expo/vector-icons/Ionicons', () => () => null);
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0 }) }));

const tank = (p: Partial<Tank>): Tank => ({ ...NEW_TANK, ...p });

describe('controlled example', () => {
  test('10 gal, 30,000 BTU/h furnace, 4 burner-hours/day → 1.31 gal/day and 7.6 days', () => {
    const f = furnaceGal('burner', 30000, { estimateGal: 0, burnerHours: '4', hours: '', dutyPct: '' });
    expect(f).toEqual({ ok: true, gal: 120000 / 91500 });
    expect((f as any).gal).toBeCloseTo(1.31, 2);
    expect(daysRemaining(10, (f as any).gal)).toBeCloseTo(7.625, 3);
  });
  test('hours × duty gives the same burn as the equivalent burner hours', () => {
    const d = furnaceGal('duty', 30000, { estimateGal: 0, burnerHours: '', hours: '8', dutyPct: '50' });
    expect((d as any).gal).toBeCloseTo(burnerGal(30000, 4), 10);
  });
});

describe('tanks', () => {
  test('capacity versus actual fuel, in pounds or gallons', () => {
    expect(toGal(42, 'lb')).toBeCloseTo(10);
    expect(tankGal(tank({ capacity: '40', capUnit: 'lb', mode: 'percent', percent: '50' }))).toEqual({ ok: true, capacityGal: 40 / 4.2, availableGal: 20 / 4.2 });
    expect(tankGal(tank({ capacity: '20', capUnit: 'gal', mode: 'amount', amount: '42', amountUnit: 'lb' }))).toEqual({ ok: true, capacityGal: 20, availableGal: 10 });
  });
  test('multiple tanks add up', () => {
    const r = tanksTotal([tank({ capacity: '20', capUnit: 'lb', percent: '100' }), tank({ capacity: '10', capUnit: 'gal', percent: '25' })]);
    expect(r).toMatchObject({ ok: true });
    expect((r as any).availableGal).toBeCloseTo(20 / 4.2 + 2.5);
    expect((r as any).capacityGal).toBeCloseTo(20 / 4.2 + 10);
  });
  test('impossible or missing tank values are refused in plain words', () => {
    expect(tankGal(tank({ capacity: '' }))).toEqual({ ok: false, error: 'Tank 1: enter its capacity.' });
    expect(tankGal(tank({ percent: '120' }), 1)).toEqual({ ok: false, error: 'Tank 2: enter a fill level from 0 to 100%.' });
    expect(tankGal(tank({ capacity: '20', capUnit: 'lb', mode: 'amount', amount: '6', amountUnit: 'gal' }))).toMatchObject({ ok: false, error: expect.stringContaining('more than its capacity') });
    expect(tanksTotal([tank({}), tank({ amount: '', mode: 'amount' })])).toEqual({ ok: false, error: 'Tank 2: enter the propane on hand.' });
  });
});

describe('appliances', () => {
  test('estimate mode keeps the existing model value; burner mode uses BTU × hours', () => {
    expect(applianceGal('Stove', 'estimate', 0.2, '', '')).toEqual({ ok: true, gal: 0.2 });
    expect((applianceGal('Water heater', 'burner', 0.5, '10000', '1.5') as any).gal).toBeCloseTo(15000 / 91500);
    expect(applianceGal('Fridge', 'burner', 0.2, '', '24')).toEqual({ ok: false, error: 'Fridge: enter its BTU per hour rating.' });
    expect(applianceGal('Fridge', 'burner', 0.2, '1500', '25')).toEqual({ ok: false, error: 'Fridge: enter burner hours per day from 0 to 24.' });
  });
  test('furnace inputs are validated, never silently zero', () => {
    expect(furnaceGal('burner', 30000, { estimateGal: 1, burnerHours: '', hours: '', dutyPct: '' })).toMatchObject({ ok: false });
    expect(furnaceGal('duty', 30000, { estimateGal: 1, burnerHours: '', hours: '10', dutyPct: '150' })).toMatchObject({ ok: false });
    expect(furnaceGal('estimate', 30000, { estimateGal: 1.23, burnerHours: '', hours: '', dutyPct: '' })).toEqual({ ok: true, gal: 1.23 });
  });
  test('the existing estimate model is unchanged', () => {
    const base = { outsideTempF: 35, nights: 3, nightHours: 10, rvLengthFt: 28, people: 2, showersPerDay: 1, showerMinutes: 5,
      waterHeaterMode: 'propane' as const, tankSizeLb: 40, tankFillPct: 80, furnaceBTU: 30000, mealsPerDay: 2,
      fridgeMode: 'electric' as const, genHoursPerDay: 0 };
    const r = calcPropane(base);
    expect(r.effectiveDuty).toBeCloseTo(0.35);
    expect(r.breakdown.cookGalPerNight).toBeCloseTo(0.2);
    expect(r.usableGal).toBeCloseTo(40 / 4.2 * 0.8);
  });
});

const flat = (c: any): string => Array.isArray(c) ? c.map(flat).join('') : typeof c === 'string' || typeof c === 'number' ? String(c) : '';

describe('Propane screen (Android)', () => {
  const original = Platform.OS;
  let tree: renderer.ReactTestRenderer;
  let Screen: any;
  beforeAll(() => { Screen = require('../app/components/PropaneUsageScreen').default; });
  beforeEach(() => { Object.assign(Platform, { OS: 'android' }); act(() => { tree = renderer.create(<Screen/>); }); });
  afterEach(() => { act(() => tree.unmount()); Object.assign(Platform, { OS: original }); });
  const text = () => tree.root.findAllByType(Text).map(t => flat(t.props.children)).join('\n');
  const input = (label: string) => tree.root.findAllByType(TextInput).find(t => t.props.accessibilityLabel === label)!;
  const type = (label: string, v: string) => act(() => input(label).props.onChangeText(v));
  const tap = (label: string, nth = 0) => {
    const b = tree.root.findAllByType(TouchableOpacity).filter(x => x.props.accessibilityLabel === label ||
      x.findAllByType(Text).some(t => flat(t.props.children) === label))[nth];
    act(() => b.props.onPress());
  };
  const stepperMinus = (label: string) => {
    const row = tree.root.findAll(n => n.type === Text && flat(n.props.children) === label)[0].parent!;
    act(() => row.findAllByType(TouchableOpacity)[0].props.onPress());
  };

  test('controlled example on screen: 1.31 gal/day and 7.6 days', () => {
    tap('Burner hours');
    type('Burner hours per day', '4');
    tap('Electric');                 // water heater electric (first "Electric" option)
    stepperMinus('Meals cooked / day'); stepperMinus('Meals cooked / day');
    tap('Amount on hand');
    type('Tank 1 capacity', '100');
    type('Tank 1 propane on hand', '10');
    tap('gal', 1);                   // on-hand unit (second gal option) → gallons
    const t = text();
    expect(t).toContain('1.31 gal/day');
    expect(t).toMatch(/\n7\.6\n/);
    expect(t).toContain('10.00\navailable gal');
    expect(t).toMatch(/Furnace\n1\.31 gal \(100%\)/);
  });

  test('multiple tanks with fill percentages add up, and a bad tank hides results', () => {
    tap('Add tank');
    type('Tank 2 capacity', '20');
    expect(text()).toContain('Available: 12.38 gal (52.0 lb) of 14.29 gal capacity.');  // 32 lb + 20 lb
    type('Tank 2 fill level (%)', '150');
    expect(text()).toContain('Tank 2: enter a fill level from 0 to 100%.');
    expect(text()).toContain('Results are hidden until this is fixed.');
    expect(text()).not.toContain('days remaining');
    tap('Remove tank 2');
    expect(text()).toContain('days remaining (estimate)');
  });

  test('hours × duty, fridge and stove BTU inputs feed the daily total', () => {
    tap('Hours × duty');
    type('Heating hours per day', '8');
    type('Duty cycle (% of that time burning)', '50');
    tap('Electric');
    stepperMinus('Meals cooked / day'); stepperMinus('Meals cooked / day');
    expect(text()).toContain('1.31 gal/day');
    tap('Propane', 1);               // fridge on propane
    expect(text()).toContain('1.51 gal/day'); // + 0.20 estimate
    tap('BTU × hours', 1);
    type('Fridge BTU per hour', '1500');
    type('Fridge burner hours per day', '12');
    expect(text()).toContain(`${(1.3115 + 18000 / 91500).toFixed(2)} gal/day`);
  });

  test('blank burner hours are an error, not zero use', () => {
    tap('Burner hours');
    expect(text()).toContain('Furnace: enter burner hours per day from 0 to 24.');
  });
});

describe('Propane screen (iOS unchanged)', () => {
  test('shows nights remaining from the original single-tank model', () => {
    const original = Platform.OS;
    Object.assign(Platform, { OS: 'ios' });
    const Screen = require('../app/components/PropaneUsageScreen').default;
    let tree!: renderer.ReactTestRenderer;
    act(() => { tree = renderer.create(<Screen/>); });
    const t = tree.root.findAllByType(Text).map(x => flat(x.props.children)).join('\n');
    expect(t).toContain('nights remaining');
    expect(t).toContain('Range (±20%)');
    expect(t).not.toContain('days remaining');
    expect(t).not.toContain('Add tank');
    expect(tree.root.findAllByType(TextInput)).toHaveLength(0);
    act(() => tree.unmount());
    Object.assign(Platform, { OS: original });
  });
});
