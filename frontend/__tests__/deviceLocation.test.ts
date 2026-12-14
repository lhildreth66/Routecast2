import * as Location from 'expo-location';
import { Platform } from 'react-native';
import { getPosition, requestPermission, gpsText, getPlace } from '../lib/deviceLocation';

jest.mock('react-native', () => ({ Platform: { OS: 'android' } }));
jest.mock('expo-location', () => ({
  Accuracy: { Balanced: 3, High: 4 },
  getLastKnownPositionAsync: jest.fn(), watchPositionAsync: jest.fn(),
  requestForegroundPermissionsAsync: jest.fn(), getCurrentPositionAsync: jest.fn(),
  reverseGeocodeAsync: jest.fn(),
}));

const api = jest.mocked(Location);
const remove = jest.fn();
const fix = (age = 0, accuracy: number | null = 25) => ({
  timestamp: Date.now() - age,
  coords: { latitude: -33.1234567, longitude: -120.9876543, accuracy },
} as Location.LocationObject);

let now = Date.UTC(2026, 11, 14);
beforeEach(() => {
  jest.useFakeTimers();
  jest.setSystemTime(now += 60000);
  jest.resetAllMocks();
  api.requestForegroundPermissionsAsync.mockResolvedValue({ status: "granted" } as Location.LocationPermissionResponse);
  api.getLastKnownPositionAsync.mockResolvedValue(null);
  api.watchPositionAsync.mockResolvedValue({ remove });
});
afterEach(() => jest.useRealTimers());

test('shares a permission prompt but checks again on a later tap', async () => {
  await Promise.all([requestPermission(), requestPermission()]);
  expect(api.requestForegroundPermissionsAsync).toHaveBeenCalledTimes(1);
  await requestPermission();
  expect(api.requestForegroundPermissionsAsync).toHaveBeenCalledTimes(2);
});

test('recent OS fix, then shared memory, then expiration', async () => {
  const recent = fix(5000);
  api.getLastKnownPositionAsync.mockResolvedValue(recent);
  expect(await getPosition()).toBe(recent);
  expect(await getPosition()).toBe(recent);
  expect(api.getLastKnownPositionAsync).toHaveBeenCalledTimes(1);
  expect(api.watchPositionAsync).not.toHaveBeenCalled();
  jest.advanceTimersByTime(20000);
  const newer = fix();
  api.getLastKnownPositionAsync.mockResolvedValue(newer);
  expect(await getPosition()).toBe(newer);
});

test.each([[16000, 20], [0, 101], [0, null], [-500, 10]])(
  'bypasses unsuitable fix age %s accuracy %s and shares live work', async (age, accuracy) => {
    api.getLastKnownPositionAsync.mockResolvedValue(fix(age!, accuracy));
    const result = Promise.all([getPosition(), getPosition()]);
    await jest.advanceTimersByTimeAsync(0);
    expect(api.watchPositionAsync).toHaveBeenCalledTimes(1);
    const fresh = fix();
    api.watchPositionAsync.mock.calls[0][1](fresh);
    expect(await result).toEqual([fresh, fresh]);
    expect(remove).toHaveBeenCalledTimes(1);
  });

test('bounds stuck OS lookup and both attempts, cleans up and allows another tap', async () => {
  api.getLastKnownPositionAsync.mockReturnValueOnce(new Promise(() => {}));
  const failed = expect(getPosition()).rejects.toThrow(/try again/i);
  await jest.advanceTimersByTimeAsync(10000);
  await failed;
  expect(api.watchPositionAsync).toHaveBeenCalledTimes(2);
  expect(remove).toHaveBeenCalledTimes(2);
  api.getLastKnownPositionAsync.mockResolvedValue(fix());
  await expect(getPosition()).resolves.toBeTruthy();
});

test('retries a provider error and removes a late subscription', async () => {
  api.getLastKnownPositionAsync.mockRejectedValueOnce(Error());
  api.watchPositionAsync.mockRejectedValueOnce(Error()).mockImplementationOnce(async (_, cb) => {
    cb(fix());
    return { remove };
  });
  await expect(getPosition()).resolves.toBeTruthy();
  expect(remove).toHaveBeenCalledTimes(1);
});

test('shows city and region with both signed coordinates, and falls back offline', async () => {
  api.reverseGeocodeAsync.mockResolvedValueOnce([{ city: 'Durham', region: 'NC' } as Location.LocationGeocodedAddress]);
  expect(await getPlace(36, -79)).toBe('Durham, NC');
  expect(gpsText(36, -79, 'Durham, NC')).toBe('GPS · Durham, NC\n36.000000, -79.000000');
  api.reverseGeocodeAsync.mockRejectedValueOnce(Error());
  expect(gpsText(-33.1234567, -120.9876543, await getPlace(-33, -120)))
    .toBe('GPS · -33.123457, -120.987654');
});

test('other platforms retain original Expo call and options', async () => {
  Object.assign(Platform, { OS: 'ios' });
  try {
    await getPosition({ timeInterval: 10000 });
    expect(api.getCurrentPositionAsync).toHaveBeenCalledWith({ timeInterval: 10000 });
    expect(api.getLastKnownPositionAsync).not.toHaveBeenCalled();
  } finally { Object.assign(Platform, { OS: 'android' }); }
});
