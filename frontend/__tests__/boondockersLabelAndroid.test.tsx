import React from 'react';
import renderer, { act } from 'react-test-renderer';
import { Platform, Text } from 'react-native';
import fs from 'fs';
import path from 'path';
import QuickAccessLabel from '../lib/android/QuickAccessLabel';

const style = { color: '#e4e4e7', fontSize: 14, fontWeight: '700' as const, textAlign: 'center' as const };
function render(os: 'android' | 'ios') {
  const original = Platform.OS;
  Object.assign(Platform, { OS: os });
  let tree!: renderer.ReactTestRenderer;
  act(() => { tree = renderer.create(<QuickAccessLabel style={style}>Boondockers</QuickAccessLabel>); });
  Object.assign(Platform, { OS: original });
  return tree.root.findByType(Text).props;
}

test('Android keeps the whole word on one line and shrinks to fit instead of splitting it', () => {
  const p = render('android');
  expect(p.children).toBe('Boondockers');
  expect(p.numberOfLines).toBe(1);
  expect(p.adjustsFontSizeToFit).toBe(true);
  expect(p.textBreakStrategy).toBe('simple');
  expect(p.style).toEqual(style);           // same font size, weight and centering as the other buttons
  expect(p.allowFontScaling).not.toBe(false); // system font size still respected
});

test('other platforms keep the previous one-line label', () => {
  const p = render('ios');
  expect(p.numberOfLines).toBe(1);
  expect(p.adjustsFontSizeToFit).toBeUndefined();
});

test('home button keeps its icon, button style and label style', () => {
  const src = fs.readFileSync(path.join(__dirname, '../app/index.tsx'), 'utf8');
  const button = src.slice(src.indexOf("router.push('/boondockers')}\n                    activeOpacity"), src.indexOf('</QuickAccessLabel>') + 20);
  expect(button).toContain('<Ionicons name="bonfire" size={22} color="#10b981" />');
  expect(button).toContain('<QuickAccessLabel style={styles.quickAccessText}>Boondockers</QuickAccessLabel>');
  expect(src).toMatch(/quickAccessText: \{\s+color: '#e4e4e7',\s+fontSize: 14,\s+fontWeight: '700',\s+textAlign: 'center',\s+\}/);
  expect(src).toMatch(/quickAccessBtn: \{\s+flex: 1,[\s\S]{0,120}minHeight: 110,/);
});
