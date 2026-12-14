export type AlertLevel = 'warning' | 'watch' | 'advisory' | 'statement';

export interface AlertLevelStyle {
  level: AlertLevel;
  label: string;
  color: string;
}

export const ALERT_LEVEL_STYLES: Record<AlertLevel, AlertLevelStyle> = {
  warning: { level: 'warning', label: 'WARNING', color: '#B91C1C' },
  watch: { level: 'watch', label: 'WATCH', color: '#C2410C' },
  advisory: { level: 'advisory', label: 'ADVISORY', color: '#B45309' },
  statement: { level: 'statement', label: 'STATEMENT', color: '#1D4ED8' },
};

type AlertLike = {
  id?: string;
  alert_id?: string;
  event?: string;
  headline?: string;
  areaDesc?: string;
  onset?: string;
  expires?: string;
  severity?: string;
  alert_level?: string;
  distance_miles?: number;
  properties?: {
    id?: string;
    event?: string;
    headline?: string;
    areaDesc?: string;
    onset?: string;
    effective?: string;
    expires?: string;
    ends?: string;
    senderName?: string;
  };
  [key: string]: any;
};

const norm = (v: unknown): string => String(v ?? '').replace(/\s+/g, ' ').trim().toLowerCase();

function eventName(alert: AlertLike): string {
  return norm(alert.event || alert.properties?.event || alert.headline || alert.properties?.headline);
}

/**
 * One color and label per alert, decided by the NWS product type in the event name. The NWS
 * `severity` field describes expected impact and varies between copies of the very same
 * product (a Flood Watch can be Severe or Moderate), so using it first made identical alerts
 * render in different colors; it is now only a fallback when the event names no product type.
 */
export function getAlertLevelStyle(alert: AlertLike): AlertLevelStyle {
  const ev = eventName(alert);
  if (ev.includes('warning') || ev.includes('emergency')) return ALERT_LEVEL_STYLES.warning;
  if (ev.includes('watch')) return ALERT_LEVEL_STYLES.watch;
  if (ev.includes('advisory') || /\balert\b/.test(ev)) return ALERT_LEVEL_STYLES.advisory;
  if (ev.includes('statement')) return ALERT_LEVEL_STYLES.statement;

  const sev = norm(alert.severity);
  if (sev === 'extreme' || sev === 'severe' || sev === 'high') return ALERT_LEVEL_STYLES.warning;
  if (sev === 'medium') return ALERT_LEVEL_STYLES.watch;
  return ALERT_LEVEL_STYLES.advisory;
}

function idOf(alert: AlertLike): string {
  return String(alert.id || alert.alert_id || alert.properties?.id || '');
}

/** Only merge across IDs when the identity and actual warning content agree. */
function contentKeyOf(alert: AlertLike): string {
  const p: Record<string, any> = alert.properties || {};
  const identity = [
    norm(p.event || alert.event),
    norm(p.areaDesc || alert.areaDesc || alert.areas),
    norm(p.onset || alert.onset || p.effective || alert.effective),
    norm(p.ends || alert.ends || p.expires || alert.expires),
    norm(p.senderName || alert.senderName || p.source || alert.source),
  ];
  const description = norm(p.description || alert.description || p.summary || alert.summary);
  if (!identity.every(Boolean) || !description) return '';
  const fields = ['headline', 'instruction', 'severity', 'urgency', 'certainty',
    'status', 'messageType', 'effective', 'expires', 'onset', 'ends'];
  const structured = ['geometry', 'geocode', 'affectedZones', 'parameters'];
  return JSON.stringify([
    ...identity, description,
    ...fields.map(k => norm(p[k] ?? alert[k])),
    ...structured.map(k => p[k] ?? alert[k] ?? null),
  ]);
}

/**
 * Shows each alert once. Duplicates are matched by id, and by content for copies re-issued
 * under a different id. The copy nearest the driver is kept, in the original list position.
 */
export function dedupeAlerts<T extends AlertLike>(alerts: T[] | null | undefined): T[] {
  if (!Array.isArray(alerts)) return [];
  const out: T[] = [];
  const indexByKey = new Map<string, number>();

  for (const alert of alerts) {
    const keys: string[] = [];
    const id = idOf(alert);
    const content = contentKeyOf(alert);
    if (id) keys.push(`id:${id}:${content || JSON.stringify([eventName(alert), norm(alert.properties?.headline || alert.headline), norm(alert.properties && (alert.properties as any).description || alert.description), norm(alert.severity || (alert.properties as any)?.severity)])}`);
    if (content) keys.push(`c:${content}`);

    const existing = keys.map((k) => indexByKey.get(k)).find((i) => i !== undefined);
    if (existing === undefined) {
      const at = out.push(alert) - 1;
      keys.forEach((k) => indexByKey.set(k, at));
      continue;
    }
    const kept = out[existing];
    const keptDist = typeof kept.distance_miles === 'number' ? kept.distance_miles : Infinity;
    const thisDist = typeof alert.distance_miles === 'number' ? alert.distance_miles : Infinity;
    if (thisDist < keptDist) out[existing] = alert;
    keys.forEach((k) => indexByKey.set(k, existing));
  }
  return out;
}

/**
 * The original (pre-item-63) color logic, kept verbatim so iOS rendering is unchanged by the
 * Android repair work. It checks the NWS severity field before the product type, which is the
 * cause of identical alerts rendering in different colors; Android uses getAlertLevelStyle.
 */
export function getLegacyAlertLevelStyle(
  alert: AlertLike,
  eventTitle: string
): { color: string; label: string } {
  const lev = (alert.alert_level || '').toLowerCase();
  const sev = (alert.severity || '').toLowerCase();
  const evL = eventTitle.toLowerCase();
  if (lev === 'warning' || sev === 'extreme' || sev === 'severe' || evL.includes('warning')) {
    return { color: '#B91C1C', label: 'WARNING' };
  }
  if (lev === 'watch' || evL.includes('watch')) return { color: '#C2410C', label: 'WATCH' };
  if (lev === 'advisory' || evL.includes('advisory')) return { color: '#B45309', label: 'ADVISORY' };
  if (lev === 'statement' || evL.includes('statement')) return { color: '#1D4ED8', label: 'STATEMENT' };
  if (sev === 'high') return { color: '#B91C1C', label: 'WARNING' };
  if (sev === 'medium') return { color: '#C2410C', label: 'WATCH' };
  return { color: '#374151', label: 'ADVISORY' };
}
