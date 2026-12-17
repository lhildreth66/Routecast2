import { navigationClearanceWarning, formatHeight, hasClearanceConflict } from '../app/utils/bridgeClearance';

const truck = { height_ft: 13.5, trucker_mode: true, vehicle_type: 'semi' };

describe('Google Maps handoff clearance warning (Android)', () => {
  test('no vehicle height: no warning, navigation unchanged for ordinary trips', () => {
    expect(navigationClearanceWarning(undefined, [])).toBeNull();
    expect(navigationClearanceWarning({ height_ft: null, trucker_mode: false, vehicle_type: 'car' }, [])).toBeNull();
    expect(navigationClearanceWarning({ height_ft: NaN, trucker_mode: true, vehicle_type: 'semi' }, [])).toBeNull();
  });

  test('a height with no returned bridges is NOT verified: warning still shown', () => {
    const w = navigationClearanceWarning(truck, [])!;
    expect(w.title).toBe('Clearance not verified');
    expect(w.message).toContain('13 ft 6 in');
  });

  test('a bridge below the vehicle on the checked route leads the warning', () => {
    const w = navigationClearanceWarning(truck, [{ margin_ft: 2.5 }, { margin_ft: -1.2 }])!;
    expect(w.title).toBe('Low bridge on this route');
    expect(w.message).toMatch(/lower than your 13 ft 6 in vehicle/);
  });

  test('message states Google Maps re-plans, lacks the height, and is unchecked; never says safe', () => {
    for (const alerts of [[], [{ margin_ft: 5 }], [{ margin_ft: -1 }]]) {
      const w = navigationClearanceWarning(truck, alerts)!;
      expect(w.message).toMatch(/Google Maps calculates its own route/);
      expect(w.message).toMatch(/does not receive your vehicle height/);
      expect(w.message).toMatch(/has not checked the route Google Maps chooses/);
      expect(w.message).not.toMatch(/\b(safe|all clear|verified route|cleared)\b/i);
      expect(w.confirm).toBe('I understand, open Google Maps');
    }
  });

  test('height formatting and conflict detection', () => {
    expect(formatHeight(13.5)).toBe('13 ft 6 in');
    expect(formatHeight(12 + 4 / 12)).toBe('12 ft 4 in');
    expect(formatHeight(11.99)).toBe('12 ft 0 in');
    expect(hasClearanceConflict([{ margin_ft: 0 }, { margin_ft: '-1' }])).toBe(false);
    expect(hasClearanceConflict(undefined)).toBe(false);
  });
});

import { routeClearanceBanner } from '../app/utils/bridgeClearance';

describe('route results clearance banner (Android)', () => {
  const car = { height_ft: null, trucker_mode: false, vehicle_type: 'car' };

  test('ordinary car trip without height or Trucker Mode: no banner', () => {
    expect(routeClearanceBanner(car, [], false, false)).toBeNull();
    expect(routeClearanceBanner(undefined, [], undefined, undefined)).toBeNull();
  });

  test.each([
    ['current production backend (fields missing)', [], undefined, undefined, /did not complete/],
    ['check failed', [], true, false, /did not complete/],
    ['check ran, nothing returned', [], true, true, /map records can be incomplete/],
    ['check ran, only higher clearances nearby', [{ margin_ft: 3 }], true, true, /listed in the Bridges tab/],
  ])('%s: amber Clearance Not Verified, never clear', (_l, alerts, enabled, ok, reason) => {
    const b = routeClearanceBanner(truck, alerts as any, enabled as any, ok as any)!;
    expect(b).toMatchObject({ tone: 'warning', title: 'Clearance Not Verified' });
    expect(b.detail).toMatch(reason as RegExp);
    expect(b.detail).toMatch(/Watch for posted clearances/);
    expect(`${b.title} ${b.detail}`).not.toMatch(/all clear|\bclear route\b|\bsafe\b|verified safe/i);
  });

  test('a clearance below the vehicle is red and says not to follow the route', () => {
    const b = routeClearanceBanner(truck, [{ margin_ft: -1.2 }], true, true)!;
    expect(b).toMatchObject({ tone: 'danger', title: 'Low bridge on this route' });
    expect(b.detail).toMatch(/lower than your 13 ft 6 in vehicle/);
    expect(b.detail).toMatch(/Do not follow this route/);
  });

  test('Trucker Mode without a height says no check was possible', () => {
    const b = routeClearanceBanner({ height_ft: null, trucker_mode: true, vehicle_type: 'semi' }, [], undefined, undefined)!;
    expect(b.title).toBe('Clearance Not Verified');
    expect(b.detail).toMatch(/No vehicle height was sent/);
  });
});
