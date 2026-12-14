import { dedupeAlerts, getAlertLevelStyle, ALERT_LEVEL_STYLES } from '../app/utils/weatherAlerts';

describe('getAlertLevelStyle — one color per alert, decided by the NWS product type (item 63)', () => {
  it('colors by the product type in the event name, not by the NWS severity field', () => {
    // A Flood WATCH with severity "Severe" used to render red like a Warning, while a
    // Flood Watch with severity "Moderate" rendered orange: identical alerts, two colors.
    const severe = getAlertLevelStyle({ event: 'Flood Watch', severity: 'Severe' });
    const moderate = getAlertLevelStyle({ event: 'Flood Watch', severity: 'Moderate' });
    const minor = getAlertLevelStyle({ event: 'Flood Watch', severity: 'Minor', alert_level: 'Severe' });
    expect(severe).toEqual(moderate);
    expect(severe).toEqual(minor);
    expect(severe.level).toBe('watch');
  });

  it('maps every NWS product type to its own level', () => {
    expect(getAlertLevelStyle({ event: 'Tornado Warning' }).level).toBe('warning');
    expect(getAlertLevelStyle({ event: 'Flash Flood Emergency' }).level).toBe('warning');
    expect(getAlertLevelStyle({ event: 'Winter Storm Watch' }).level).toBe('watch');
    expect(getAlertLevelStyle({ event: 'Dense Fog Advisory' }).level).toBe('advisory');
    expect(getAlertLevelStyle({ event: 'Air Quality Alert' }).level).toBe('advisory');
    expect(getAlertLevelStyle({ event: 'Special Weather Statement' }).level).toBe('statement');
  });

  it('reads the event from properties or headline when the top-level event is missing', () => {
    expect(getAlertLevelStyle({ properties: { event: 'High Wind Warning' } }).level).toBe('warning');
    expect(getAlertLevelStyle({ headline: 'Frost Advisory issued for ...' }).level).toBe('advisory');
  });

  it('is case-insensitive', () => {
    expect(getAlertLevelStyle({ event: 'severe thunderstorm WARNING' }).level).toBe('warning');
  });

  it('falls back to severity only when the event names no product type', () => {
    expect(getAlertLevelStyle({ event: 'Avalanche Something', severity: 'Extreme' }).level).toBe('warning');
    expect(getAlertLevelStyle({ event: 'Avalanche Something', severity: 'medium' }).level).toBe('watch');
    expect(getAlertLevelStyle({ event: 'Avalanche Something', severity: 'Minor' }).level).toBe('advisory');
    expect(getAlertLevelStyle({}).level).toBe('advisory');
  });

  it('gives each level one fixed color and label', () => {
    const w = getAlertLevelStyle({ event: 'Tornado Warning' });
    expect(w.color).toBe(ALERT_LEVEL_STYLES.warning.color);
    expect(w.label).toBe('WARNING');
    const colors = Object.values(ALERT_LEVEL_STYLES).map((s) => s.color);
    expect(new Set(colors).size).toBe(colors.length);
  });
});

describe('dedupeAlerts — the same alert shows once (item 62)', () => {
  const base = {
    event: 'Flood Watch',
    areaDesc: 'Wake; Durham',
    onset: '2026-12-13T18:00:00-05:00',
    expires: '2026-12-14T06:00:00-05:00',
    senderName: 'NWS Raleigh NC',
    description: 'Flooding possible near local rivers.',
  };

  it('removes repeats of the same id', () => {
    const out = dedupeAlerts([{ ...base, id: 'a' }, { ...base, id: 'a' }]);
    expect(out).toHaveLength(1);
  });

  it('removes a re-issued copy under a different id (same event, area, onset, expiry)', () => {
    const out = dedupeAlerts([
      { ...base, id: 'a' },
      { ...base, id: 'b', areaDesc: '  WAKE;  durham ' },
    ]);
    expect(out).toHaveLength(1);
    expect(out[0].id).toBe('a');
  });

  it('reads identity from alert_id and from properties too', () => {
    const out = dedupeAlerts([
      { event: 'X Warning', alert_id: 'k' },
      { event: 'X Warning', properties: { id: 'k' } },
    ]);
    expect(out).toHaveLength(1);
  });

  it('never merges a different area or a different expiry', () => {
    const out = dedupeAlerts([
      { ...base, id: 'a' },
      { ...base, id: 'b', areaDesc: 'Orange; Chatham' },
      { ...base, id: 'c', expires: '2026-12-14T09:00:00-05:00' },
    ]);
    expect(out).toHaveLength(3);
  });

  it('keeps the copy closest to the driver, in the original position', () => {
    const out = dedupeAlerts([
      { event: 'Other Warning', id: 'z', distance_miles: 5 },
      { ...base, id: 'a', distance_miles: 80 },
      { ...base, id: 'b', distance_miles: 12 },
    ]);
    expect(out.map((a) => a.id)).toEqual(['z', 'b']);
  });

  it('keeps distinct sparse alerts even when their event matches', () => {
    expect(dedupeAlerts([
      { id: 'a', event: 'Flood Watch' },
      { id: 'b', event: 'Flood Watch' },
    ])).toHaveLength(2);
  });

  it('retains changed instructions, descriptions and severity', () => {
    expect(dedupeAlerts([
      { ...base, id: 'a', severity: 'Moderate' },
      { ...base, id: 'b', description: 'A different river is flooding', severity: 'Moderate' },
      { ...base, id: 'c', instruction: 'Evacuate now', severity: 'Moderate' },
      { ...base, id: 'a', severity: 'Extreme' },
    ])).toHaveLength(4);
  });

  it('keeps alerts that carry no identity at all rather than guessing', () => {
    expect(dedupeAlerts([{}, {}])).toHaveLength(2);
  });

  it('is safe on non-array input', () => {
    expect(dedupeAlerts(undefined as any)).toEqual([]);
    expect(dedupeAlerts(null as any)).toEqual([]);
  });
});

describe('getLegacyAlertLevelStyle — iOS rendering is unchanged by the Android repair', () => {
  const { getLegacyAlertLevelStyle } = require('../app/utils/weatherAlerts');

  it('still treats a Severe-severity Flood Watch as a red Warning (original behavior, iOS only)', () => {
    expect(getLegacyAlertLevelStyle({ event: 'Flood Watch', severity: 'Severe' }, 'Flood Watch')).toEqual({
      color: '#B91C1C',
      label: 'WARNING',
    });
  });

  it('keeps the original grey default and the original watch/advisory/statement mapping', () => {
    expect(getLegacyAlertLevelStyle({}, 'Something')).toEqual({ color: '#374151', label: 'ADVISORY' });
    expect(getLegacyAlertLevelStyle({}, 'Flood Watch')).toEqual({ color: '#C2410C', label: 'WATCH' });
    expect(getLegacyAlertLevelStyle({}, 'Frost Advisory')).toEqual({ color: '#B45309', label: 'ADVISORY' });
    expect(getLegacyAlertLevelStyle({}, 'Special Weather Statement')).toEqual({ color: '#1D4ED8', label: 'STATEMENT' });
  });
});
