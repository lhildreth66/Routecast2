import { distanceKm } from './connectivity';
import type { CaliforniaStation } from './caltrans';
import points from './caltrans-points.json';

// Caltrans, Commercial Vehicle Enforcement Facilities, downloaded 2026-12-14.
// https://publish.data.ca.gov/dataset/commercial-vehicle-enforcement-facilities
// CC Attribution. Extracted five fields only. Distances are calculated locally.
export function californiaStations(lat:number, lon:number, miles:number): CaliforniaStation[] {
  if (![lat,lon,miles].every(Number.isFinite) || Math.abs(lat)>90 || Math.abs(lon)>180 || miles<=0) return [];
  const results: CaliforniaStation[] = [];
  for (const p of points) {
    const distance = distanceKm(lat,lon,p.latitude,p.longitude)/1.609344;
    if (distance > miles) continue;
    results.push({
      name:p.name, latitude:p.latitude, longitude:p.longitude, direction:p.direction,
      highway:p.route == null ? undefined : 'Route '+p.route,
      distance_miles:Math.round(distance*10)/10, status:'unknown', bypass_available:false,
    });
  }
  return results.sort((a,b)=>a.distance_miles-b.distance_miles);
}
