const FEET_PER_MILE = 5280;
const MIN_FEET = 50;

/**
 * Human-readable route distance that never reads a real short route as "0 mi". Under a tenth
 * of a mile it switches to feet, under ten miles it keeps one decimal, and beyond that it
 * shows whole miles. Missing, zero or invalid input gives "--" (unknown), never "0 mi".
 */
export function formatDistanceMiles(miles: number | null | undefined): string {
  if (typeof miles !== 'number' || !Number.isFinite(miles) || miles <= 0) return '--';
  if (miles < 0.1) {
    const feet = Math.max(MIN_FEET, Math.round((miles * FEET_PER_MILE) / 10) * 10);
    return `${feet} ft`;
  }
  const tenths = Math.round(miles * 10) / 10;
  if (tenths >= 10) return `${Math.round(miles)} mi`;
  return `${tenths.toFixed(1)} mi`;
}
