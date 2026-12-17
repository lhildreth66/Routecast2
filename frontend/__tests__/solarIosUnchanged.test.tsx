import React from 'react';
import renderer from 'react-test-renderer';

jest.mock('axios', () => ({ get: jest.fn(), post: jest.fn() }));
jest.mock('expo-router', () => ({ useRouter: () => ({ back: jest.fn() }) }));
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
jest.mock('react-native-safe-area-context', () => ({ SafeAreaView: 'View', useSafeAreaInsets: () => ({ top: 0, bottom: 0 }) }));
jest.mock('../lib/components/LocationSearchBox', () => () => null);
jest.mock('../lib/components/AndroidGpsText', () => () => null);
jest.mock('../lib/apiConfig', () => ({ buildUrl: (p: string) => p }));
jest.mock('../lib/useLocationSearch', () => ({ useLocationSearch: () => ({ lat: '', lon: '' }) }));

const flat = (c: any): string => Array.isArray(c) ? c.map(flat).join('') : typeof c === 'string' || typeof c === 'number' ? String(c) : '';

// Platform stays iOS (the test default), so the screen takes its original path.
describe('Solar screen (iOS unchanged)', () => {
  test('keeps the original totals, inverter breakdown and wording', async () => {
    const s = screen(require('../app/solar-forecast').default);
    const t0 = s.text();
    expect(t0).toContain('Daily load: 1360 Wh/day');
    expect(t0).not.toContain('Each battery');
    expect(t0).not.toContain('Measured values');
    await s.calculate();
    const t = s.text();
    expect(t).toContain('Effective AC capacity');
    expect(t).toContain('1877 Wh');        // 2400 × 0.85 × 0.92, as before
    s.pressText('\u25bc Assumptions & methodology');
    expect(s.text()).toContain('Applied to usable battery');
    expect(s.text()).not.toContain('Measured vs estimated');
    s.unmount();
  });
});

function screen(Screen: any) {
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

