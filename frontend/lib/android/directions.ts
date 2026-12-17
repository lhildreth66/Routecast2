// Directions to a facility (truck stop, parking, dump station, and others). iOS and web open
// the same Google Maps link as before. Android first checks the signed-in account's saved
// vehicle profile and shows the clearance warning for Trucker Mode and RV profiles.
import { Alert, Linking, Platform } from 'react-native';
import { useAuth } from '../../contexts/AuthContext';
import { loadVehicleProfile, profileHeightFt, Storage } from './home';
import { placeDirectionsWarning } from '../../app/utils/bridgeClearance';

export const directionsUrl = (lat: number, lon: number) =>
  `https://www.google.com/maps/dir/?api=1&destination=${lat},${lon}`;

// Device storage is loaded only when directions are opened, so screens importing this file
// have no storage side effects at load time.
const deviceStorage = (): Storage => {
  const m = require('@react-native-async-storage/async-storage');
  return (m && m.default) || m;
};

export async function openDirections(lat: number, lon: number, userId: string | undefined, os: string = Platform.OS,
  storage?: Storage) {
  const url = directionsUrl(lat, lon);
  if (os !== 'android') { Linking.openURL(url); return; }
  let warning = null;
  if (userId) {
    try {
      const { ok, profile } = await loadVehicleProfile(storage || deviceStorage(), userId);
      // An unreadable profile is unknown, not an ordinary vehicle: warn.
      warning = ok ? placeDirectionsWarning(profile, profileHeightFt(profile))
        : placeDirectionsWarning({ trucker_mode: true, vehicle_type: 'unknown' }, null);
    } catch {
      // Profile unreadable: warn rather than assume an ordinary vehicle.
      warning = placeDirectionsWarning({ trucker_mode: true, vehicle_type: 'unknown' }, null);
    }
  }
  if (!warning) { Linking.openURL(url); return; }
  Alert.alert(warning.title, warning.message, [
    { text: 'Cancel', style: 'cancel' },
    { text: warning.confirm, style: 'destructive', onPress: () => { Linking.openURL(url); } },
  ], { cancelable: true });
}

/** Hook for screens: returns openDirections bound to the signed-in account. */
export function useDirections() {
  const { user } = useAuth();
  return (lat: number, lon: number) => openDirections(lat, lon, user?.user_id);
}
