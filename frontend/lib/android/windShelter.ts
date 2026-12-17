// Android Wind Shelter: parking orientation from the NWS gridpoint forecast.
// Guidance only. Terrain, trees and buildings are not measured, so no shelter is assumed.
import axios from 'axios';
import { compass } from './sunWind';

// Same gust bands as wind_shelter_service.py and the previous Android screen.
export const GUST_BANDS = { moderate: 15, high: 35 };
export const LOOKAHEAD_HOURS = 24;
export const SHIFT_WINDOW_HOURS = 12;
export const SHIFT_DEGREES = 45;     // a turn this large is reported as a significant change
export const LIGHT_WIND_MPH = 5;     // direction in lighter wind is too variable to call a shift
export const GUST_RISE_MPH = 10;     // overnight gust rise worth reporting
export const NIGHT = { start: 20, end: 8 }; // phone's local clock

type Field = { uom?: string; values?: { validTime: string; value: number | null }[] };
export type Hour = { at: number; sustained?: number; gust?: number; direction?: number };
export type Forecast = { updated?: number; hours: Hour[] };

const HOUR = 3600000;
const MPH: Record<string, number> = { 'km_h-1': 1 / 1.609344, 'm_s-1': 2.236936, mi_h: 1, 'mi_h-1': 1, kt: 1.15078 };

function hoursOf(field: Field | undefined, first: number, count: number, convert: (v: number) => number | undefined) {
  const out = new Map<number, number>();
  for (const row of field?.values || []) {
    const [start, duration] = String(row?.validTime || '').split('/');
    const d = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?)?$/.exec(duration || '');
    const begin = Date.parse(start);
    if (!d || !Number.isFinite(begin) || typeof row.value !== 'number') continue;
    const end = begin + ((+d[1] || 0) * 1440 + (+d[2] || 0) * 60 + (+d[3] || 0)) * 60000;
    const value = convert(row.value);
    if (value === undefined) continue;
    for (let i = 0; i < count; i++) {
      const at = first + i * HOUR;
      if (at + HOUR > begin && at < end && !out.has(at)) out.set(at, value);
    }
  }
  return out;
}

/** Hourly sustained wind, gust and direction for the next 24 hours. Missing values stay missing. */
export function parseForecast(props: Record<string, any> | null | undefined, now: number): Forecast {
  const first = Math.floor(now / HOUR) * HOUR;
  const count = LOOKAHEAD_HOURS + 1;
  const speed = (f: Field | undefined) => {
    const factor = MPH[f?.uom?.split(':').pop() || ''];
    return (v: number) => factor && v >= 0 ? Math.round(v * factor * 10) / 10 : undefined;
  };
  const sustained = hoursOf(props?.windSpeed, first, count, speed(props?.windSpeed));
  const gust = hoursOf(props?.windGust, first, count, speed(props?.windGust));
  const degrees = props?.windDirection?.uom?.includes('degree');
  const direction = hoursOf(props?.windDirection, first, count, v => degrees && v >= 0 && v <= 360 ? v % 360 : undefined);
  const hours: Hour[] = [];
  for (let i = 0; i < count; i++) {
    const at = first + i * HOUR;
    const h: Hour = { at };
    if (sustained.has(at)) h.sustained = sustained.get(at);
    if (gust.has(at)) h.gust = gust.get(at);
    if (direction.has(at)) h.direction = direction.get(at);
    hours.push(h);
  }
  const updated = Date.parse(props?.updateTime);
  return Number.isFinite(updated) ? { updated, hours } : { hours };
}

export async function localForecast(lat: string, lon: string, now = Date.now()) {
  const options = { timeout: 5000, headers: { 'User-Agent': 'RouteCast Android (routecastweather.com)' } };
  const point = await axios.get('https://api.weather.gov/points/' + Number(lat).toFixed(4) + ',' + Number(lon).toFixed(4), options);
  const url = point.data?.properties?.forecastGridData;
  if (typeof url !== 'string' || !url.startsWith('https://api.weather.gov/gridpoints/')) throw Error('No NWS grid');
  const grid = await axios.get(url, options);
  return parseForecast(grid.data?.properties, now);
}

export const angleBetween = (a: number, b: number) => { const d = Math.abs(a - b) % 360; return d > 180 ? 360 - d : d; };

/** First hour in the next 12 hours whose direction turns 45° or more from now. Light-wind hours are skipped. */
export function directionShift(hours: Hour[], from: number) {
  const end = (hours[0]?.at ?? 0) + SHIFT_WINDOW_HOURS * HOUR;
  for (const h of hours.slice(1)) {
    if (h.at > end) break;
    if (h.direction === undefined || (h.sustained !== undefined && h.sustained < LIGHT_WIND_MPH)) continue;
    if (angleBetween(h.direction, from) >= SHIFT_DEGREES) return { at: h.at, to: h.direction };
  }
  return null;
}

/** The coming night on the phone's clock: now until 8 AM if already night, otherwise 8 PM to 8 AM. */
export function nightWindow(now: number) {
  const d = new Date(now);
  const at = (day: number, hour: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + day, hour).getTime();
  const h = d.getHours();
  if (h >= NIGHT.start) return { start: now, end: at(1, NIGHT.end) };
  if (h < NIGHT.end) return { start: now, end: at(0, NIGHT.end) };
  return { start: at(0, NIGHT.start), end: at(1, NIGHT.end) };
}

/** Highest forecast gust tonight, and whether it is 10 mph or more above the current gust. */
export function overnightGusts(hours: Hour[], now: number, currentGust?: number) {
  const { start, end } = nightWindow(now);
  let peak: Hour | null = null;
  for (const h of hours) {
    if (h.at + HOUR <= start || h.at >= end || h.gust === undefined) continue;
    if (!peak || h.gust > (peak.gust as number)) peak = h;
  }
  if (!peak) return null;
  const rise = currentGust === undefined ? undefined : Math.round(((peak.gust as number) - currentGust) * 10) / 10;
  return { at: peak.at, gust: peak.gust as number, rise, increasing: rise !== undefined && rise >= GUST_RISE_MPH };
}

export type Side = 'front' | 'right' | 'rear' | 'left';
const OPPOSITE: Record<Side, Side> = { front: 'rear', rear: 'front', left: 'right', right: 'left' };
export const SIDE_TEXT: Record<Side, string> = {
  front: 'front (nose)', rear: 'rear', right: 'passenger side (right)', left: "driver's side (left)",
};

/** Which side of an RV pointing `heading` faces wind coming from `from`. */
export function exposure(from: number, heading: number) {
  const rel = ((from - heading) % 360 + 360) % 360;
  const windward: Side = rel < 45 || rel >= 315 ? 'front' : rel < 135 ? 'right' : rel < 225 ? 'rear' : 'left';
  return { windward, leeward: OPPOSITE[windward], broadside: windward === 'left' || windward === 'right' };
}

export const gustBand = (gust: number) => gust >= GUST_BANDS.high ? 'High' : gust >= GUST_BANDS.moderate ? 'Moderate' : 'Low';

/** Awning advice from the gust band and which side the awning is on. Never says the awning is safe. */
export function awningAdvice(gust: number | undefined, awningSide: 'windward' | 'leeward' | null) {
  const lines: string[] = [];
  if (gust === undefined) lines.push('No gust value is available. Retract the awning when you leave the RV or go to sleep.');
  else if (gust >= GUST_BANDS.high) lines.push('Retract the awning and secure it. Gusts are in the high band.');
  else if (gust >= GUST_BANDS.moderate) lines.push('Consider retracting the awning, and retract it before leaving or sleeping. Gusts are in the moderate band.');
  else lines.push('Gusts are in the low band, but sudden gusts can still catch an awning. Retract it when you leave or sleep.');
  if (awningSide === 'windward') lines.push('With your current heading, the awning side faces the wind.');
  if (awningSide === 'leeward') lines.push('With your current heading, the awning side is downwind. Wind can still lift an awning from below, and the direction can change.');
  lines.push("Follow your awning manufacturer's wind limit.");
  return lines;
}

export const SHELTER_NOTE = 'Terrain, trees and buildings were not measured, so no shelter or wind reduction is assumed. This guidance does not establish safe parking conditions.';

export const fmtTime = (ms: number) => new Date(ms).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' });
export const dirText = (deg: number) => compass(deg) + ' (' + Math.round(deg) + '°)';
