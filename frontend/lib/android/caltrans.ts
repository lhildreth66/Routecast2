// Metro resolves caltrans.android.ts on Android only.
export type CaliforniaStation = {
  name: string;
  latitude: number;
  longitude: number;
  highway?: string;
  direction: string;
  distance_miles: number;
  status: 'unknown';
  bypass_available: false;
};

export function californiaStations(_lat:number, _lon:number, _miles:number): CaliforniaStation[] {
  return [];
}
