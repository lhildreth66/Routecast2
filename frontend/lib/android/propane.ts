export function step(value:number, delta:number, min:number, max:number) {
  const next = value + delta;
  return Number.isFinite(next) ? Math.min(max,Math.max(min,next)) : value;
}
export const furnace = (enabled:boolean, btu:number) => enabled ? btu : 0;
