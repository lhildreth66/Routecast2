// Android propane planner math. Uses the same BTU and weight constants as usePropaneUsage.
import { PROPANE_BTU_PER_GAL, PROPANE_LB_PER_GAL } from '../../app/hooks/usePropaneUsage';

export type Unit = 'gal' | 'lb';
export type Tank = { capacity: string; capUnit: Unit; mode: 'percent' | 'amount'; percent: string; amount: string; amountUnit: Unit };
export const MAX_TANKS = 4;
export const NEW_TANK: Tank = { capacity: '20', capUnit: 'lb', mode: 'percent', percent: '100', amount: '', amountUnit: 'gal' };

const num = (s: string) => { const t = String(s ?? '').trim(); const v = Number(t); return t !== '' && Number.isFinite(v) ? v : NaN; };
export const toGal = (value: number, unit: Unit) => unit === 'lb' ? value / PROPANE_LB_PER_GAL : value;
export const toLb = (gal: number) => gal * PROPANE_LB_PER_GAL;

/** Propane actually in one tank, from a fill percent of its capacity or an amount on hand. */
export function tankGal(t: Tank, index = 0): { ok: true; capacityGal: number; availableGal: number } | { ok: false; error: string } {
  const name = `Tank ${index + 1}`;
  const cap = num(t.capacity);
  if (!(cap > 0)) return { ok: false, error: `${name}: enter its capacity.` };
  const capacityGal = toGal(cap, t.capUnit);
  if (t.mode === 'percent') {
    const p = num(t.percent);
    if (!(p >= 0 && p <= 100)) return { ok: false, error: `${name}: enter a fill level from 0 to 100%.` };
    return { ok: true, capacityGal, availableGal: capacityGal * p / 100 };
  }
  const a = num(t.amount);
  if (!(a >= 0)) return { ok: false, error: `${name}: enter the propane on hand.` };
  const availableGal = toGal(a, t.amountUnit);
  if (availableGal > capacityGal + 1e-9) return { ok: false, error: `${name}: the amount on hand is more than its capacity.` };
  return { ok: true, capacityGal, availableGal };
}

export function tanksTotal(tanks: Tank[]) {
  let capacityGal = 0, availableGal = 0;
  for (let i = 0; i < tanks.length; i++) {
    const r = tankGal(tanks[i], i);
    if (!r.ok) return { ok: false as const, error: r.error };
    capacityGal += r.capacityGal; availableGal += r.availableGal;
  }
  return { ok: true as const, capacityGal, availableGal };
}

/** Gallons per day for a burner of `btuPerHour` that actually burns `hours` per day. */
export const burnerGal = (btuPerHour: number, hours: number) => btuPerHour * hours / PROPANE_BTU_PER_GAL;

export type FurnaceMode = 'estimate' | 'burner' | 'duty';
/** Furnace gallons per day. 'estimate' keeps the existing temperature model's figure. */
export function furnaceGal(mode: FurnaceMode, btu: number, f: { estimateGal: number; burnerHours: string; hours: string; dutyPct: string }) {
  if (mode === 'estimate') return { ok: true as const, gal: f.estimateGal };
  if (mode === 'burner') {
    const h = num(f.burnerHours);
    return h >= 0 && h <= 24 ? { ok: true as const, gal: burnerGal(btu, h) } : { ok: false as const, error: 'Furnace: enter burner hours per day from 0 to 24.' };
  }
  const h = num(f.hours), d = num(f.dutyPct);
  if (!(h >= 0 && h <= 24)) return { ok: false as const, error: 'Furnace: enter heating hours per day from 0 to 24.' };
  if (!(d >= 0 && d <= 100)) return { ok: false as const, error: 'Furnace: enter a duty cycle from 0 to 100%.' };
  return { ok: true as const, gal: burnerGal(btu, h * d / 100) };
}

export type ApplianceMode = 'estimate' | 'burner';
/** Fridge, water heater or stove: the existing estimate, or rated BTU/hour × burner hours per day. */
export function applianceGal(name: string, mode: ApplianceMode, estimateGal: number, btu: string, hours: string) {
  if (mode === 'estimate') return { ok: true as const, gal: estimateGal };
  const b = num(btu), h = num(hours);
  if (!(b > 0)) return { ok: false as const, error: `${name}: enter its BTU per hour rating.` };
  if (!(h >= 0 && h <= 24)) return { ok: false as const, error: `${name}: enter burner hours per day from 0 to 24.` };
  return { ok: true as const, gal: burnerGal(b, h) };
}

export const daysRemaining = (availableGal: number, galPerDay: number) => galPerDay > 0 ? availableGal / galPerDay : Infinity;
