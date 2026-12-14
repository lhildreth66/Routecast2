import { decimal } from './site';
export type Trip = {capacity:string[];fill:string[];people:string;showers:string[];minutes:string;flow:string};

export function water(t:Trip) {
  const people = decimal(t.people);
  const cap = t.capacity.map(x=>decimal(x));
  const fills = t.fill.map(x=>decimal(x,100));
  const weekly = t.showers.map(x=>decimal(x));
  const minutes = decimal(t.minutes);
  const flow = decimal(t.flow);
  if (!Number.isInteger(people) || people < 1 || weekly.length !== people ||
      cap.length !== 3 || fills.length !== 3 || !cap.every(x=>Number.isSafeInteger(x) && x > 0) ||
      ![...fills,...weekly,minutes,flow].every(Number.isFinite) || !minutes || !flow) return null;

  // Each gallon going to a drain also came out of the fresh tank.
  const shower = weekly.reduce((sum,x)=>sum+x,0)*flow*minutes/7;
  const gray = people*2 + shower;
  const black = people;
  const daily = [people*2 + gray + black, gray, black];
  if (!daily.every(Number.isFinite)) return null;
  const available = cap.map((x,i)=>x*(i ? 100-fills[i] : fills[i])/100);
  const days = available.map((x,i)=>x/daily[i]);
  const limit = Math.min(...days);
  const left = available.map((x,i)=>Math.max(0,x-limit*daily[i]));
  return {daily,days,limit,left,available,weekly:weekly.reduce((a,b)=>a+b,0)/people};
}
