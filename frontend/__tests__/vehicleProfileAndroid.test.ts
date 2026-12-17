import {
  loadVehicleProfile, saveVehicleProfile, sanitizeProfile, profileHeightFt, profileKey, DEFAULT_VEHICLE_PROFILE,
} from '../lib/android/home';

function memory(initial: Record<string, string> = {}) {
  const data: Record<string, string> = { ...initial };
  return { data, async getItem(k: string) { return k in data ? data[k] : null; }, async setItem(k: string, v: string) { data[k] = v; } };
}
const truck = { vehicle_type: 'semi', trucker_mode: true, height_feet: '13', height_inches: '6' };
const rv = { vehicle_type: 'rv', trucker_mode: false, height_feet: '12', height_inches: '9.5' };

describe('vehicle profile storage (Android)', () => {
  test('no saved profile: defaults, nothing written', async () => {
    const s = memory();
    expect(await loadVehicleProfile(s, 'u1')).toEqual({ ok: true, profile: DEFAULT_VEHICLE_PROFILE, found: false });
    expect(s.data).toEqual({});
  });

  test('saved values come back exactly after an app restart', async () => {
    const s = memory();
    await saveVehicleProfile(s, 'u1', truck);
    const restarted = memory(s.data);
    expect((await loadVehicleProfile(restarted, 'u1')).profile).toEqual(truck);
    await saveVehicleProfile(restarted, 'u1', rv);
    expect((await loadVehicleProfile(memory(restarted.data), 'u1')).profile).toEqual(rv);
  });

  test('accounts on one device keep separate profiles', async () => {
    const s = memory();
    await saveVehicleProfile(s, 'A', truck);
    await saveVehicleProfile(s, 'B', rv);
    expect((await loadVehicleProfile(s, 'A')).profile).toEqual(truck);
    expect((await loadVehicleProfile(s, 'B')).profile).toEqual(rv);
    expect((await loadVehicleProfile(s, 'C')).profile).toEqual(DEFAULT_VEHICLE_PROFILE);
    expect(profileKey('A')).not.toBe(profileKey('B'));
  });

  test('unreadable profile: copied aside, defaults used, reported', async () => {
    const s = memory({ [profileKey('u1')]: '{"vehicle_type":' });
    const r = await loadVehicleProfile(s, 'u1');
    expect(r).toMatchObject({ ok: false, profile: DEFAULT_VEHICLE_PROFILE });
    expect(Object.entries(s.data).filter(([k]) => k.includes(':unreadable:')).map(([, v]) => v)).toEqual(['{"vehicle_type":']);
  });

  test('unknown or malformed fields fall back safely; typed height kept as text', () => {
    expect(sanitizeProfile({ vehicle_type: 'spaceship', trucker_mode: 'yes', height_feet: 13, height_inches: null }))
      .toEqual({ vehicle_type: 'car', trucker_mode: false, height_feet: '13', height_inches: '' });
    expect(sanitizeProfile(null)).toEqual(DEFAULT_VEHICLE_PROFILE);
    expect(sanitizeProfile([1, 2])).toEqual(DEFAULT_VEHICLE_PROFILE);
  });

  test('height counts only when the profile needs one and it is valid', () => {
    expect(profileHeightFt(truck)).toBe(13.5);
    expect(profileHeightFt(rv)).toBeCloseTo(12 + 9.5 / 12, 6);
    expect(profileHeightFt({ ...truck, height_feet: '' })).toBeNull();
    expect(profileHeightFt({ ...truck, height_feet: '20' })).toBeNull();
    expect(profileHeightFt({ ...truck, trucker_mode: false, vehicle_type: 'car' })).toBeNull();
  });
});
