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
    expect(w.title).toBe('Low bridge on or near this route');
    expect(w.message).toMatch(/lower than your 13 ft 6 in vehicle on or near/);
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
    expect(b).toMatchObject({ tone: 'danger', title: 'Low bridge on or near this route' });
    expect(b.detail).toMatch(/lower than your 13 ft 6 in vehicle/);
    expect(b.detail).toMatch(/Do not follow this route until you confirm/);
  });

  test('Trucker Mode without a height says no check was possible', () => {
    const b = routeClearanceBanner({ height_ft: null, trucker_mode: true, vehicle_type: 'semi' }, [], undefined, undefined)!;
    expect(b.title).toBe('Clearance Not Verified');
    expect(b.detail).toMatch(/No vehicle height was sent/);
  });
});

import { classifyBridges, distanceText, severityOf, ON_ROUTE_METERS } from '../app/utils/bridgeClearance';

describe('bridge list presentation (Android)', () => {
  // polyline6 encoder for fixtures
  function encode(points: [number, number][]) {
    let out = '', pl = 0, pn = 0;
    const enc = (v: number) => { v = v < 0 ? ~(v << 1) : v << 1; let s = ''; while (v >= 0x20) { s += String.fromCharCode((0x20 | (v & 0x1f)) + 63); v >>= 5; } return s + String.fromCharCode(v + 63); };
    for (const [lat, lon] of points) { const la = Math.round(lat * 1e6), lo = Math.round(lon * 1e6); out += enc(la - pl) + enc(lo - pn); pl = la; pn = lo; }
    return out;
  }
  // A straight north-south route along one street (about 650 m).
  const route = encode([[36.0, -78.9070], [35.9970, -78.9070], [35.9940, -78.9070]]);
  const alert = (name: string, lat: number, lon: number, clearance: number, miles: number, extra: object = {}) =>
    ({ bridge_name: name, latitude: lat, longitude: lon, clearance_ft: clearance, vehicle_height_ft: 13.5, margin_ft: +(clearance - 13.5).toFixed(1), distance_miles: miles, ...extra });

  test('a record on the route line is "on this route"; one 200 m away is only "near"', () => {
    const rows = classifyBridges([
      alert('Rail bridge', 35.9969, -78.9070, 12.33, 0.2),
      alert('Parallel street bridge', 35.9969, -78.9048, 12.0, 0.2),
    ], route);
    expect(rows.map(r => [r.name, r.placement])).toEqual([
      ['Rail bridge', 'on_route'], // both too low for the vehicle: on-route ranks first
      ['Parallel street bridge', 'near_route'],
    ]);
  });

  test('the 30 m threshold is measured to the route line, not to sample points', () => {
    const justOn = classifyBridges([alert('A', 35.9955, -78.9070 + 25 / (111320 * Math.cos(35.9955 * Math.PI / 180)), 12, 0.3)], route);
    const justOff = classifyBridges([alert('B', 35.9955, -78.9070 + 40 / (111320 * Math.cos(35.9955 * Math.PI / 180)), 12, 0.3)], route);
    expect(ON_ROUTE_METERS).toBe(30);
    expect(justOn[0].placement).toBe('on_route');
    expect(justOff[0].placement).toBe('near_route');
  });

  test('nothing is ever labelled avoided; without route geometry every record is "near"', () => {
    const rows = classifyBridges([alert('Rail bridge', 35.9969, -78.9070, 12.33, 0.2)], undefined);
    expect(rows[0].placement).toBe('near_route');
    expect(JSON.stringify(rows)).not.toMatch(/avoid/i);
  });

  test('sorted most severe first, then on-route before near, then by distance', () => {
    const rows = classifyBridges([
      alert('Higher far', 35.9969, -78.9070, 16, 0.5),
      alert('Tight', 35.9990, -78.9070, 14.0, 0.1),
      alert('Too low near', 35.9969, -78.9000, 12, 0.05),
      alert('Too low on route', 35.9960, -78.9070, 12, 0.3),
      alert('Low', 35.9950, -78.9070, 15.0, 0.4),
    ], route);
    expect(rows.map(r => [r.name, r.severity])).toEqual([
      ['Too low on route', 'too_low'], ['Too low near', 'too_low'], ['Tight', 'tight'], ['Low', 'low'], ['Higher far', 'higher'],
    ]);
  });

  test('distances are meaningful on short trips; missing data stays unknown', () => {
    expect(distanceText(0)).toBe('Within 0.1 mi of the start');
    expect(distanceText(0.34)).toBe('0.3 mi from the start');
    expect(distanceText(12.26)).toBe('12.3 mi from the start');
    expect(distanceText(undefined)).toBe('Distance unknown');
    const [row] = classifyBridges([{ latitude: 35.9969, longitude: -78.907 }], route);
    expect(row).toMatchObject({ name: 'Unnamed structure', clearance_ft: null, margin_ft: null, severity: 'unknown' });
  });

  test('margin is derived when the server omits it; severity bands', () => {
    const [row] = classifyBridges([{ bridge_name: 'X', clearance_ft: 12.33, vehicle_height_ft: 13.5, latitude: 1, longitude: 1 }], route);
    expect(row.severity).toBe('too_low');
    expect([severityOf(-0.1), severityOf(0), severityOf(0.99), severityOf(1), severityOf(1.99), severityOf(2), severityOf(null)])
      .toEqual(['too_low', 'tight', 'tight', 'low', 'low', 'higher', 'unknown']);
  });
});
