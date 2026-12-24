import { validateVehicleHeight, needsVehicleHeight, HEIGHT_LIMITS_FT } from '../lib/android/home';

describe('vehicle height input (Android)', () => {
  test('Trucker Mode and RV trips need a height; other trips do not', () => {
    expect(needsVehicleHeight(true, 'car')).toBe(true);
    expect(needsVehicleHeight(false, 'rv')).toBe(true);
    expect(needsVehicleHeight(true, 'rv')).toBe(true);
    for (const t of ['car', 'suv', 'truck', 'semi', 'motorcycle', 'trailer']) expect(needsVehicleHeight(false, t)).toBe(false);
  });

  test.each([
    ['13', '6', 13.5], ['12', '4', 12 + 4 / 12], ['13', '0', 13], ['10', '11.5', 10 + 11.5 / 12],
    ['6', '0', 6], ['16', '0', 16], [' 13 ', ' 6 ', 13.5],
  ])('accepts %s ft %s in', (ft, inch, expected) => {
    const r = validateVehicleHeight(ft as string, inch as string);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.ft).toBeCloseTo(expected as number, 6);
  });

  test('blank height is refused, never replaced by a default', () => {
    const r = validateVehicleHeight('', '');
    expect(r).toEqual({ ok: false, message: expect.stringMatching(/Enter your measured vehicle height/) });
  });

  test.each([
    ['13', ''], ['', '6'], ['13.5', '0'], ['13', '12'], ['13', '-1'], ['13x', '0'], ['0', '0'], ['thirteen', '6'],
  ])('rejects malformed %s ft %s in', (ft, inch) => {
    const r = validateVehicleHeight(ft, inch);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.message).toMatch(/whole feet plus inches under 12/);
  });

  test.each([['5', '11'], ['16', '1'], ['40', '0'], ['1', '0']])('rejects implausible %s ft %s in', (ft, inch) => {
    const r = validateVehicleHeight(ft, inch);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.message).toMatch(/between 6 ft and 16 ft/);
  });

  test('limits are 6 to 16 ft and fit Mapbox max_height (10 m) after conversion', () => {
    expect(HEIGHT_LIMITS_FT).toEqual({ min: 6, max: 16 });
    expect(HEIGHT_LIMITS_FT.max * 0.3048).toBeLessThanOrEqual(10);
  });
});
