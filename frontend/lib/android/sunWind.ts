// RouteCast clear-sky planning model, not observed irradiance.
export function peakHours(latitude:number, day:number) {
  const rad = Math.PI/180;
  const lat = latitude*rad;
  const decl = 23.44*rad*Math.sin(2*Math.PI*(day-81)/365);
  const elevation = 90 - Math.abs(latitude-decl/rad);
  if (elevation <= 0) return 0;
  const hour = Math.acos(Math.max(-1,Math.min(1,-Math.tan(lat)*Math.tan(decl))));
  return 5.5 * (elevation/90)**0.75 * (2*hour/Math.PI);
}

export function todayHours(latitude:number, now = new Date()) {
  const year = now.getFullYear();
  const day = (Date.UTC(year,now.getMonth(),now.getDate())-Date.UTC(year,0,0))/86400000;
  return peakHours(latitude,day);
}

const directions = 'N NNE NE ENE E ESE SE SSE S SSW SW WSW W WNW NW NNW'.split(' ');
export const compass = (degrees:number) => degrees >= 0 && degrees <= 360 ?
  directions[Math.round(degrees/22.5)%16] : null;

const short:Record<string,string> = {fridge:'12V Fridge',phone:'Phone',fan:'Roof Fan',cpap:'CPAP',laptop:'Laptop',tv:'TV',coffee:'Coffee',other:'Other'};
export const shortLabel = (id:string,label:string) => short[id] || label;
