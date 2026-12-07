/**
 * Rendered output (react-test-renderer) for the Account card rows: the value must stack under
 * its label on narrow screens and at larger font sizes instead of running underneath it.
 */
import React from 'react';
import renderer, { act } from 'react-test-renderer';
import { StyleSheet } from 'react-native';

jest.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }), { virtual: true });

import { InfoRow, shouldStackRow } from '../app/components/InfoRow';

const LONG = 'All features enabled, including truck routing, push weather alerts and live radar';

function render(props: { fontScale: number; windowWidth: number; value?: any }) {
  let tree: renderer.ReactTestRenderer;
  act(() => {
    tree = renderer.create(
      <InfoRow icon="layers-outline" label="Features" value={props.value ?? LONG} testID="features-row"
        fontScale={props.fontScale} windowWidth={props.windowWidth} />,
    );
  });
  const root = tree!.root;
  const row = root.findAll((n) => (n.type as any) === 'View' && n.props.testID === 'features-row')[0];
  const texts = root.findAllByType('Text' as any);
  return { row: StyleSheet.flatten(row.props.style), texts, tree: tree! };
}

describe('shouldStackRow', () => {
  it('stacks at 1.2x font scale or wider, and below 360dp of width; stays side by side otherwise', () => {
    expect(shouldStackRow(1, 411)).toBe(false);
    expect(shouldStackRow(1.1, 360)).toBe(false);
    expect(shouldStackRow(1.2, 411)).toBe(true);
    expect(shouldStackRow(2, 411)).toBe(true);
    expect(shouldStackRow(1, 359)).toBe(true);
    expect(shouldStackRow(1, 320)).toBe(true);
  });
});

describe('InfoRow layout', () => {
  it('is a single side-by-side row on a normal phone at default font size, value wrapping on the right', () => {
    const { row, texts } = render({ fontScale: 1, windowWidth: 411 });
    expect(row.flexDirection).toBe('row');
    const value = StyleSheet.flatten(texts.find((t) => t.props.children === LONG)!.props.style);
    expect(value.textAlign).toBe('right');
    expect(value.flexShrink).toBe(1);
    expect(value.minWidth).toBe(0); // lets the text wrap instead of overflowing the row
  });

  it('stacks label above value with increased font sizes', () => {
    const { row, texts } = render({ fontScale: 1.6, windowWidth: 411 });
    expect(row.flexDirection).toBe('column');
    expect(row.alignItems).toBe('flex-start');
    const value = StyleSheet.flatten(texts.find((t) => t.props.children === LONG)!.props.style);
    expect(value.textAlign).toBe('left');
    expect(value.alignSelf).toBe('stretch');
  });

  it('stacks on a small screen even at the default font size', () => {
    expect(render({ fontScale: 1, windowWidth: 320 }).row.flexDirection).toBe('column');
  });

  it('renders the label and the full value exactly once in every mode (nothing truncated or duplicated)', () => {
    for (const mode of [{ fontScale: 1, windowWidth: 411 }, { fontScale: 2, windowWidth: 320 }]) {
      const { texts } = render(mode);
      expect(texts.filter((t) => t.props.children === 'Features')).toHaveLength(1);
      expect(texts.filter((t) => t.props.children === LONG)).toHaveLength(1);
      for (const t of texts) expect(t.props.numberOfLines).toBeUndefined();
    }
  });

  it('accepts a custom node as the value (status dot) in both layouts', () => {
    const node = <></>;
    expect(() => render({ fontScale: 1, windowWidth: 411, value: node })).not.toThrow();
    expect(() => render({ fontScale: 2, windowWidth: 320, value: node })).not.toThrow();
  });
});
