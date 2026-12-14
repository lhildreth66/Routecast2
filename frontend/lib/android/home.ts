export function heightFt(ft:string, inches:string) {
  if (!/^\d+$/.test(ft.trim()) || !/^\d+(?:\.\d+)?$/.test(inches.trim())) return null;
  const value = Number(ft) + Number(inches)/12;
  return Number(inches)<12 && value>0 && Number.isFinite(value) ? value : null;
}

type Route={origin:string;destination:string;stops?:{type:string;location:string}[];created_at:string};

export function routeFields(route:Route) {
  const origin = route?.origin?.trim();
  const destination = route?.destination?.trim();
  if (!origin || !destination || origin === 'Current Location') return null;
  return {origin,destination,coords:null,current:false,stops:Array.isArray(route.stops)?route.stops:[]};
}

export function mergeRoutes<T extends Route>(local:T[],remote:T[]) {
  const seen = new Set<string>();
  return [...local,...remote].sort((a,b)=>Date.parse(b.created_at)-Date.parse(a.created_at)).filter(r=>{
    const fields=routeFields(r);
    if (!fields) return false;
    const key=JSON.stringify([fields.origin,fields.destination]);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }).slice(0,10);
}

export const savedKey = (name:string, user:string) => name+':user:'+user;
