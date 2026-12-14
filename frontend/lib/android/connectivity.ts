export const carriers = {
  'Verizon':'https://www.verizon.com/coverage-map/',
  'AT&T':'https://www.att.com/maps/wireless-coverage.html',
  'T-Mobile':'https://www.t-mobile.com/coverage/map',
};
export type Carrier=keyof typeof carriers;
export type Point={lat?:number;lon?:number;tags?:Record<string,string>};
export function mapQuery(lat:number,lon:number,mode:'sky'|'cell') {
  const at = lat.toFixed(4)+','+lon.toFixed(4);
  const close = '(around:75,'+at+')';
  const query = mode === 'cell' ?
    'node["communication:mobile_phone"="yes"](around:10000,'+at+');' :
    '(way[building]'+close+';node[natural=tree]'+close+';way[natural~"^(wood|tree_row)$"]'+close+';way[landuse=forest]'+close+';);';
  return '[out:json][timeout:6];'+query+'out body;';
}

export function distanceKm(lat:number,lon:number,a:number,b:number) {
  const rad = Math.PI/180;
  const h = Math.sin((a-lat)*rad/2)**2 + Math.cos(lat*rad)*Math.cos(a*rad)*Math.sin((b-lon)*rad/2)**2;
  return 12742*Math.asin(Math.sqrt(Math.min(1,h)));
}

export function nearest(data:Point[],lat:number,lon:number,carrier:Carrier) {
  let km = Infinity;
  const pattern = {Verizon:/\bverizon\b/i,'AT&T':/\bat&t\b/i,'T-Mobile':/\bt[ -]?mobile\b/i}[carrier];
  for (const {lat:a,lon:b,tags} of data) {
    if (tags?.['communication:mobile_phone'] !== 'yes' || !pattern.test(tags.operator || '')) continue;
    if (typeof a !== 'number' || typeof b !== 'number' || Math.abs(a)>90 || Math.abs(b)>180) continue;
    const d = distanceKm(lat,lon,a,b);
    if (d<=10) km = Math.min(d,km);
  }
  return Number.isFinite(km) ? km : null;
}

export function features(data:Point[]) {
  const out = [];
  if (data.some(p=>p.tags?.building && p.tags.building !== 'no')) out.push('buildings');
  if (data.some(p=>p.tags?.landuse === 'forest' || ['tree','wood','tree_row'].includes(p.tags?.natural || ''))) out.push('trees');
  return out;
}

export const sectors = ['North','East','South','West','Overhead'];
export function sky(values:number[]) {
  if (values.length !== sectors.length || values.some(v=>![0,1,2].includes(v))) return null;
  const blocked = sectors.filter((_,i)=>values[i]>0);
  return blocked.length ? 'Obstructions observed · '+blocked.join(', ')+'. Compare a more open spot and repeat the sky scan.' :
    'No visible obstructions reported. Verify the actual dish view with the Starlink app.';
}
