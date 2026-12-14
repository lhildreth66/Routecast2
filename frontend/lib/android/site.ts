import type { Point } from './connectivity';
import axios from 'axios';

export function decimal(value: string, max = Infinity) {
  const n = Number(value);
  return /^(?:\d+\.?\d*|\.\d+)$/.test(value.trim()) && Number.isFinite(n) && n <= max ? n : NaN;
}

// Match campsite_index_service.py. Android takes percentages instead of fractions.
export function campsite(values: string[]) {
  const [gust, shade, slope, access, signal, road] = values.map((v,i) =>
    decimal(v, i === 0 || i === 2 ? Infinity : 100));
  const parts = [Math.max(0,100-2.5*gust), 40+5*Math.sqrt(shade), Math.max(0,100-4*slope), access, signal, road];
  if (!parts.every(Number.isFinite)) return null;
  const total = parts.reduce((sum,x,i) => sum + x * [20,15,15,15,15,20][i],0)/100;
  // Python round uses ties to even.
  return { score: total % 2 === 0.5 ? Math.floor(total) : Math.round(total), parts };
}

// Monotonic model. Wind and slope run in the opposite direction to ratings.
// Bound missing inputs without treating them as actual observations.
export function possibleScores(values:string[]) {
  const missing = values.filter(v=>!v.trim()).length;
  if (!missing || missing === values.length) return null;
  const bound = (limits:string[]) => campsite(values.map((v,i)=>v.trim() || limits[i]))?.score;
  const low = bound(['40','0','25','0','0','0']);
  const high = bound(['0','100','0','100','100','100']);
  return low == null || high == null ? null : [low,high];
}

type Wind = { gust?: number; direction?: number };
type MapData = { shade?: number; access?: number };
type GridField = { uom?: string; values?: {validTime:string; value:number|null}[] };

function current(field: GridField | undefined, now: number) {
  return field?.values?.find(row => {
    const [start, duration] = row.validTime.split('/');
    const d = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?)?$/.exec(duration);
    if (!d) return false;
    const minutes = (+d[1] || 0)*1440 + (+d[2] || 0)*60 + (+d[3] || 0);
    const elapsed = now - Date.parse(start);
    return elapsed >= 0 && elapsed < minutes*60000;
  })?.value;
}

export function windAt(grid: {windGust?: GridField; windDirection?: GridField}, now: number): Wind {
  const gust = current(grid.windGust, now);
  const direction = current(grid.windDirection, now);
  const units: Record<string,number> = {'km_h-1':1/1.609344, 'm_s-1':2.236936, mi_h:1, 'mi_h-1':1, kt:1.15078};
  const factor = units[grid.windGust?.uom?.split(':').pop() || ''];
  const wind: Wind = {};
  if (typeof gust === 'number' && gust >= 0 && factor) wind.gust = Math.round(gust*factor*10)/10;
  if (typeof direction === 'number' && direction >= 0 && direction <= 360 &&
      grid.windDirection?.uom?.includes('degree')) wind.direction = direction;
  return wind;
}

export async function localWind(lat:string, lon:string) {
  const options = { timeout:5000, headers:{'User-Agent':'RouteCast Android (routecastweather.com)'} };
  const point = await axios.get('https://api.weather.gov/points/'+Number(lat).toFixed(4)+','+Number(lon).toFixed(4), options);
  const url = point.data?.properties?.forecastGridData;
  if (typeof url !== 'string' || !url.startsWith('https://api.weather.gov/gridpoints/')) throw Error('No NWS grid');
  const grid = await axios.get(url, options);
  return windAt(grid.data.properties, Date.now());
}

// Nearby features are proxies only. OSM silence is not evidence of open terrain.
export function mappedSite(data: {elements?: {tags?:Record<string,string>}[]; remark?: string}) {
  const result: MapData = {};
  if (data.remark || !Array.isArray(data.elements)) return result;
  const roads: Record<string,number> = {primary:90,secondary:85,tertiary:80,unclassified:60,residential:70,service:50,track:40};
  for (const {tags:t} of data.elements) {
    if (!t) continue;
    if (t.natural === 'wood' || t.landuse === 'forest' || t.natural === 'tree_row') result.shade = 60;
    if ([t.access,t.vehicle,t.motor_vehicle].some(v => ['no','private'].includes(v))) continue;
    const road = roads[t.highway];
    if (Number.isFinite(road)) result.access = Math.max(result.access || 0, road);
  }
  return result;
}

export async function nearby(lat:string, lon:string) {
  const around = '(around:200,'+Number(lat).toFixed(4)+','+Number(lon).toFixed(4)+')';
  const query = '[out:json][timeout:5];(way[highway]'+around+';way[natural~"^(wood|tree_row)$"]'+around+';way[landuse=forest]'+around+';);out tags;';
  try { return mappedSite({elements:await queryMap(query)}); }
  catch { return {}; }
}

export async function queryMap(query:string):Promise<Point[]> {
  for (const host of ['overpass-api.de','overpass.kumi.systems']) {
    try {
      const res = await axios.post('https://'+host+'/api/interpreter', 'data='+encodeURIComponent(query),
        {timeout:6000, headers:{'Content-Type':'application/x-www-form-urlencoded'}});
      if (Array.isArray(res.data?.elements) && !res.data.remark && !res.data.error && !res.data.errors &&
          res.data.elements.every((e: unknown) => e !== null && typeof e === 'object' && !Array.isArray(e))) {
        return res.data.elements;
      }
    } catch { /* Try the existing alternate mirror. */ }
  }
  throw Error('Map data unavailable');
}

export async function loadSite(wind:()=>Promise<Wind>, map:()=>Promise<MapData>): Promise<Wind & MapData> {
  const results = await Promise.allSettled([wind(), map()]);
  return Object.assign({}, ...results.map(r => r.status === 'fulfilled' ? r.value : {}));
}
