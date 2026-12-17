jest.mock('@react-native-async-storage/async-storage', () => require('@react-native-async-storage/async-storage/jest/async-storage-mock'));
jest.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ user: null }) }));

import AsyncStorage from '@react-native-async-storage/async-storage';
import { Alert, Linking } from 'react-native';
import {
  loadVehicleProfile, saveVehicleProfile, sanitizeProfile, profileHeightFt, profileKey, DEFAULT_VEHICLE_PROFILE,
} from '../lib/android/home';
import { openDirections, directionsUrl } from '../lib/android/directions';
import { placeDirectionsWarning } from '../app/utils/bridgeClearance';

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

describe('facility directions warning (Android)', () => {
  test('wording: Google Maps plans its own route, gets no height, unchecked; never safe', () => {
    const w = placeDirectionsWarning({ trucker_mode: true, vehicle_type: 'semi' }, 13.5)!;
    expect(w.title).toBe('Clearance not verified');
    expect(w.message).toMatch(/Google Maps will plan its own route to this place/);
    expect(w.message).toMatch(/does not receive your vehicle height/);
    expect(w.message).toMatch(/13 ft 6 in vehicle/);
    expect(w.message).not.toMatch(/\b(safe|all clear)\b/i);
    const missing = placeDirectionsWarning({ trucker_mode: false, vehicle_type: 'rv' }, null)!;
    expect(missing.message).toMatch(/No valid vehicle height is saved/);
    expect(placeDirectionsWarning({ trucker_mode: false, vehicle_type: 'car' }, null)).toBeNull();
    expect(placeDirectionsWarning(null, null)).toBeNull();
  });

  describe('openDirections', () => {
    let open: jest.SpyInstance, alert: jest.SpyInstance;
    beforeEach(async () => {
      await AsyncStorage.clear();
      open = jest.spyOn(Linking, 'openURL').mockResolvedValue(true as any);
      alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    });
    afterEach(() => { open.mockRestore(); alert.mockRestore(); });
    const URL = directionsUrl(35.99, -78.9);

    test('iOS: unchanged, opens the same link with no warning and no profile read', async () => {
      await saveVehicleProfile(AsyncStorage, 'u1', truck);
      const reads = (AsyncStorage.getItem as jest.Mock).mock.calls.length;
      await openDirections(35.99, -78.9, 'u1', 'ios');
      expect(open).toHaveBeenCalledWith(URL);
      expect(alert).not.toHaveBeenCalled();
      expect((AsyncStorage.getItem as jest.Mock).mock.calls.length).toBe(reads);
    });

    test('Android, ordinary car profile: opens directly', async () => {
      await saveVehicleProfile(AsyncStorage, 'u1', DEFAULT_VEHICLE_PROFILE);
      await openDirections(35.99, -78.9, 'u1', 'android');
      expect(open).toHaveBeenCalledWith(URL);
      expect(alert).not.toHaveBeenCalled();
    });

    test.each([['Trucker Mode', truck], ['RV', rv], ['Trucker Mode without a height', { ...truck, height_feet: '' }]])(
      'Android, %s: warning first; Google Maps opens only after the driver confirms', async (_l, profile) => {
        await saveVehicleProfile(AsyncStorage, 'u1', profile);
        await openDirections(35.99, -78.9, 'u1', 'android');
        expect(open).not.toHaveBeenCalled();
        const [title, , buttons] = alert.mock.calls[0];
        expect(title).toBe('Clearance not verified');
        buttons.find((b: any) => b.style === 'cancel').onPress?.();
        expect(open).not.toHaveBeenCalled();
        buttons.find((b: any) => b.text === 'I understand, open Google Maps').onPress();
        expect(open).toHaveBeenCalledWith(URL);
      });

    test('Android, unreadable profile: treated as unknown and warned, not as a car', async () => {
      await AsyncStorage.setItem(profileKey('u1'), 'not json');
      await openDirections(35.99, -78.9, 'u1', 'android');
      expect(open).not.toHaveBeenCalled();
      expect(alert).toHaveBeenCalled();
    });

    test("Android: one account's truck profile never applies to another account", async () => {
      await saveVehicleProfile(AsyncStorage, 'truck-driver', truck);
      await openDirections(35.99, -78.9, 'someone-else', 'android');
      expect(alert).not.toHaveBeenCalled();
      expect(open).toHaveBeenCalledWith(URL);
    });
  });
});
