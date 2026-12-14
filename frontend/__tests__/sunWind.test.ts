import { peakHours, compass, shortLabel } from '../lib/android/sunWind';
test('equinox at equator uses project reference and zero survives polar night',()=>{
  expect(peakHours(0,81)).toBeCloseTo(5.5);
  expect(peakHours(80,355)).toBe(0);
  expect(peakHours(-80,172)).toBe(0);
  expect(peakHours(80,172)).toBeGreaterThan(0);
});
test.each([[0,'N'],[90,'E'],[180,'S'],[270,'W'],[315,'NW'],[360,'N'],[11.25,'NNE']])('wind from %s', (angle,expected)=>{
  expect(compass(Number(angle))).toBe(expected);
});
test('invalid wind is never displayed as north',()=>{
  expect(compass(361)).toBeNull();
  expect(compass(-5)).toBeNull();
  expect(compass(NaN)).toBeNull();
});
test('shortens long labels without changing other appliances',()=>{
  expect(shortLabel('fridge','12V Compressor Fridge')).toBe('12V Fridge');
  expect(shortLabel('xyz','Test')).toBe('Test');
});
