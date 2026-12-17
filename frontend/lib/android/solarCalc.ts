// Android solar and battery math. Estimates unless the user enters measured values.
export const INVERTER_EFF = 0.92;   // DC-to-AC conversion; applies to AC loads only
export const SYSTEM_LOSS = 0.77;    // share of rated panel output reaching the battery (wiring, MPPT, heat, dust)
export const FRIDGE_DUTY = 0.5;     // estimated compressor run time; replace with your fridge's figure
export const BATTERY_VOLTS = [6, 12, 24] as const;

/** Defaults for the built-in appliances. Phone, lights, pump, fan and 12V fridge run on DC; the rest through the inverter. */
export const DEFAULT_AC: Record<string, boolean> = {
  fridge: false, lights: false, pump: false, phone: false, fan: false,
  cpap: true, laptop: true, tv: true, microwave: true, coffee: true, airfryer: true, other: true,
};

const n = (s: string | undefined) => { const v = Number(String(s ?? '').trim()); return String(s ?? '').trim() !== '' && Number.isFinite(v) && v >= 0 ? v : NaN; };
export const numberOrZero = (s: string | undefined) => { const v = n(s); return Number.isFinite(v) ? v : 0; };

export type Load = { watts: number; hours: number; minutes: number; ac: boolean; duty?: number };

/** Energy the appliance uses per day, before any inverter loss. */
export const loadWh = (l: Load) => l.watts * (l.hours + l.minutes / 60) * (l.duty ?? 1);
/** Energy taken from the battery per day. Only AC loads pass through the inverter. */
export const batteryWh = (l: Load) => l.ac ? loadWh(l) / INVERTER_EFF : loadWh(l);

export function dailyLoads(loads: Load[]) {
  let ac = 0, dc = 0;
  for (const l of loads) (l.ac ? (ac += loadWh(l)) : (dc += loadWh(l)));
  return { acWh: ac, dcWh: dc, inverterLossWh: ac / INVERTER_EFF - ac, drawWh: ac / INVERTER_EFF + dc };
}

/** Duty cycle from a percent string. Blank or out of range is invalid, never silently 100%. */
export function dutyFromPercent(s: string) {
  const v = n(s);
  return Number.isFinite(v) && v > 0 && v <= 100 ? v / 100 : NaN;
}

export type Bank =
  | { ok: true; series: number; parallel: number; totalWh: number; bankAh: number }
  | { ok: false; error: string };

/** Battery bank wiring. Series raises voltage; parallel strings add amp-hours. */
export function bankOf(count: number, ahEach: number, batteryVolts: number, systemVolts: number): Bank {
  if (!(count >= 1) || !Number.isInteger(count)) return { ok: false, error: 'Enter at least one battery.' };
  if (!(ahEach > 0)) return { ok: false, error: 'Enter the amp-hour rating of each battery.' };
  if (batteryVolts > systemVolts) return { ok: false, error: `A ${batteryVolts} V battery cannot make a ${systemVolts} V system.` };
  const series = systemVolts / batteryVolts;
  if (!Number.isInteger(series)) return { ok: false, error: `${batteryVolts} V batteries cannot be wired to make ${systemVolts} V.` };
  if (count % series !== 0) return { ok: false, error: `A ${systemVolts} V bank of ${batteryVolts} V batteries needs them in groups of ${series} in series. ${count} cannot be split evenly.` };
  const parallel = count / series;
  return { ok: true, series, parallel, totalWh: count * batteryVolts * ahEach, bankAh: parallel * ahEach };
}

export const solarWh = (arrayWatts: number, sunHours: number) => arrayWatts * sunHours * SYSTEM_LOSS;

/** Days the usable battery lasts. With solar, null means production covers use on the modeled day. */
export function runtimeDays(usableWh: number, drawWh: number, solarWhDay = 0) {
  if (!(drawWh > 0)) return { noSun: Infinity, withSun: null as number | null };
  const deficit = drawWh - solarWhDay;
  return { noSun: usableWh / drawWh, withSun: deficit > 0 ? usableWh / deficit : null };
}

/** Upgrade sizes. Battery count is rounded to whole series strings so the bank can actually be wired. */
export function upgrades(opts: {
  drawWh: number; solarWhDay: number; sunHours: number; panelWatts: number; panels: number;
  series: number; batteryVolts: number; ahEach: number; dod: number; count: number; days?: number;
}) {
  const { drawWh, solarWhDay, sunHours, panelWatts, panels, series, batteryVolts, ahEach, dod, count, days = 2 } = opts;
  const perPanel = panelWatts * sunHours * SYSTEM_LOSS;
  const deficit = drawWh - solarWhDay;
  const extraWatts = deficit > 0 && sunHours > 0 ? Math.ceil(deficit / (sunHours * SYSTEM_LOSS)) : 0;
  const stringWh = series * batteryVolts * ahEach * dod;
  const strings = drawWh > 0 && stringWh > 0 ? Math.ceil(drawWh * days / stringWh) : 0;
  return {
    panelsNeeded: drawWh > 0 && perPanel > 0 ? Math.ceil(drawWh / perPanel) : null,
    panelsToAdd: extraWatts > 0 && panelWatts > 0 ? Math.max(0, Math.ceil(extraWatts / panelWatts)) : 0,
    extraWatts,
    batteriesFor2Days: strings * series,
    stringsFor2Days: strings,
    hasPanels: panels,
    hasBatteries: count,
  };
}

/** A measured value from the user wins over an estimate. Blank means not measured. */
export function measuredOr(measured: string, estimate: number) {
  const v = n(measured);
  return Number.isFinite(v) && v > 0 ? { value: v, measured: true } : { value: estimate, measured: false };
}
