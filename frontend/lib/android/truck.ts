import { distanceKm } from './connectivity';

type Place={name:string;latitude:number;longitude:number};
const norm=(text:string)=>text.toLowerCase().replace(/[^a-z0-9]/g,'');
export function within<T extends {distance_miles:number}>(list:T[], radius:number) {
  return list.filter(x=>Number.isFinite(x.distance_miles) && x.distance_miles>=0 && x.distance_miles<=radius);
}

export function cleanStops<T extends Place & {brand?:string}>(list:T[]) {
  const out:T[]=[];
  for (const stop of list) {
    const key=norm(stop.name);
    if (out.some(p=>norm(p.name)===key && distanceKm(p.latitude,p.longitude,stop.latitude,stop.longitude)<0.05)) continue;
    const copy={...stop};
    if (copy.brand && key.includes(norm(copy.brand))) delete copy.brand;
    out.push(copy);
  }
  return out;
}

export const filters = {all:'All',repair:'Repair',tire:'Tires',wash:'Truck wash',cat:'CAT Scale'};
export type Filter=keyof typeof filters;
type Service={name:string;service_type:string};
export function serviceKind(service:Service) {
  const name=service.name;
  if (/\bcat\s*scales?\b/i.test(name)) return 'cat';
  if (service.service_type==='wash' || /\bwash\b/i.test(name)) {
    return /\b(truck|tractor.trailer|semi|18.wheeler|blue beacon|fleet wash)\b/i.test(name) ? 'wash' : null;
  }
  if (/\b(tires?|tyres?)\b/i.test(name)) return 'tire';
  return service.service_type;
}
export function serviceList<T extends Service>(list:T[], filter:Filter) {
  return list.flatMap(item=>{
    const kind=serviceKind(item);
    if (!kind || (filter!=='all' && filter!==kind)) return [];
    return [{...item,service_type:kind}];
  });
}

export type Parking={address?:string;fee?:string;reservation?:string;reservation_required?:boolean};
export function parkingDetails(p:Parking) {
  const fee=p.fee?.trim();
  const cost=!fee ? 'Fee unknown' : /^no$|^free$/i.test(fee) ? 'Free' : /^yes$|^paid$/i.test(fee) ? 'Paid' : fee;
  const reservation=p.reservation?.toLowerCase();
  const policy=p.reservation_required === true || reservation==='required' ? 'Reservation required' :
    p.reservation_required === false ? 'Reservation not required' :
    reservation==='yes' ? 'Reservations available · requirement unknown' :
    reservation==='no' ? 'Reservations unavailable' : 'Reservation policy unknown';
  return [p.address?.trim() || 'Street address unavailable',cost,policy];
}

export function stationName(p:Place & {highway?:string;direction?:string}) {
  const label=[p.name,p.highway,p.direction].filter((x,i)=>x && (i===0 || !norm(p.name).includes(norm(x)))).join(' · ');
  return p.highway || /\d/.test(p.name) ? label : label+' · '+p.latitude.toFixed(4)+', '+p.longitude.toFixed(4);
}

type Kind = 'parking'|'weigh'|'service';
export function mapDetails(name:string, data:{tags?:Record<string,string>}[],kind:Kind) {
  if (!norm(name)) return null;
  const matches = data.filter(p=>p.tags?.name && norm(p.tags.name)===norm(name));
  if (matches.length!==1 || !matches[0].tags) return null;
  const t=matches[0].tags;
  const address=[t['addr:housenumber'],t['addr:street'],t['addr:city'],t['addr:state']].filter(Boolean).join(' ');
  if (kind==='parking') return parkingDetails({address,fee:t.fee,reservation:t.reservation});
  if (kind==='weigh') return [address || 'Highway unavailable', t.opening_hours ? 'Listed hours · '+t.opening_hours : 'Listed hours unavailable','Live status unknown'];
  return [address,t.hgv==='yes' || t.hgv==='designated' ? 'Truck access mapped' :
    t.hgv==='no' ? 'Trucks excluded on map' : 'Truck access unknown',
    t['service:vehicle:truck_repair']==='yes' ? 'Truck repair mapped · call to confirm' : 'Commercial capability unverified', t.phone || t['contact:phone']].filter(Boolean);
}

export function restrictionResponse(data:{restrictions?:unknown;message?:unknown}|null) {
  const rows=data?.restrictions;
  const message=typeof data?.message==='string' ? data.message.trim() : '';
  const valid=Array.isArray(rows) && rows.every(r=>r && typeof r.type==='string' &&
    typeof r.name==='string' && typeof r.restriction==='string' && Number.isFinite(r.distance_miles) &&
    (r.value == null || typeof r.value==='string') && (r.details==null || typeof r.details==='string'));
  return valid ? {restrictions:rows,message} :
    {restrictions:[],message:message || 'Restriction data unavailable. Try again later.'};
}
