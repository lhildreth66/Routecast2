import { Platform } from 'react-native';
import * as Location from 'expo-location';

const maxAge = 15000;
const requiredAccuracy = 100;
let cached: Location.LocationObject | undefined;
let pending: Promise<Location.LocationObject> | undefined;
let permission: ReturnType<typeof Location.requestForegroundPermissionsAsync> | undefined;

export function requestPermission() {
  if (Platform.OS !== 'android') return Location.requestForegroundPermissionsAsync();
  // Share the prompt, never the grant. Permission can change between taps.
  return permission ??= Location.requestForegroundPermissionsAsync().finally(() => {
    permission = undefined;
  });
}

function usable(fix?: Location.LocationObject | null): fix is Location.LocationObject {
  if (!fix) return false;
  const age = Date.now() - fix.timestamp;
  const { accuracy, latitude, longitude } = fix.coords;
  return age >= 0 && age <= maxAge && accuracy != null && accuracy >= 0 &&
    accuracy <= requiredAccuracy && Math.abs(latitude) <= 90 && Math.abs(longitude) <= 180;
}

async function lastKnown() {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      Location.getLastKnownPositionAsync({ maxAge, requiredAccuracy }),
      new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), 500); }),
    ]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

// A short-lived watch lets us stop native updates even if a fix never arrives.
function liveFix(accuracy: Location.Accuracy, timeout: number) {
  return new Promise<Location.LocationObject>((resolve, reject) => {
    let subscription: Location.LocationSubscription | undefined;
    let done = false;
    const finish = (fix?: Location.LocationObject) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      subscription?.remove();
      if (fix) resolve(fix);
      else reject(new Error('Unable to get an accurate GPS location. Check location settings and try again.'));
    };
    const timer = setTimeout(finish, timeout);
    Location.watchPositionAsync(
      { accuracy, timeInterval: 1000, distanceInterval: 0 },
      fix => { if (usable(fix)) finish(fix); },
      () => finish(),
    ).then(sub => {
      if (done) sub.remove();
      else subscription = sub;
    }, () => finish());
  });
}

async function androidPosition() {
  if (usable(cached)) return cached;
  const recent = await lastKnown();
  if (usable(recent)) return recent;
  return liveFix(Location.Accuracy.Balanced, 4000)
    .catch(() => liveFix(Location.Accuracy.High, 5000));
}

// Call only after foreground permission has been granted.
export function getPosition(options: Location.LocationOptions = {}) {
  if (Platform.OS !== 'android') return Location.getCurrentPositionAsync(options);
  return pending ??= androidPosition().then(fix => {
    cached = fix;
    return fix;
  }).finally(() => { pending = undefined; });
}

export async function getPlace(latitude: number, longitude: number) {
  try {
    const [place] = await Location.reverseGeocodeAsync({ latitude, longitude });
    return [place?.city || place?.subregion, place?.region].filter(Boolean).join(', ');
  } catch {
    return '';
  }
}

export function gpsText(latitude: number, longitude: number, place: string) {
  const coords = latitude.toFixed(6) + ', ' + longitude.toFixed(6);
  return 'GPS · ' + (place ? place + '\n' : '') + coords;
}
