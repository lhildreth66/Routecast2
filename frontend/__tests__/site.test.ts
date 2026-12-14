import { possibleScores, campsite, loadSite, windAt, mappedSite } from '../lib/android/site';

const now = Date.parse('2026-12-14T18:30:00Z');
const field = (value: number, uom: string) => ({ uom, values: [{validTime:'2026-12-14T18:00:00+00:00/PT2H',value}] });
test('honors NWS validity and units, distinguishing calm from missing data', () => {
  const grid = { windGust:field(32.18688,'wmoUnit:km_h-1'), windDirection:field(270,'wmoUnit:degree_(angle)') };
  expect(windAt(grid, now)).toEqual({gust:20, direction:270});
  expect(windAt(grid, now+7200000)).toEqual({});
  expect(windAt({windGust:field(0,'wmoUnit:m_s-1')}, now).gust).toBe(0);
  expect(windAt({windGust:field(80,'unknown')}, now)).toEqual({});
});
test('uses the six project weights, nonlinear shade and thresholds', () => {
  expect(campsite(['20','25','5','80','60','75'])).toEqual({score:68, parts:[50,65,80,80,60,75]});
  expect(campsite(['50','0','30','0','0','0'])?.score).toBe(6);
  expect(campsite(['0','100','0','100','100','100'])?.score).toBe(98);
});
test.each(['', ' ', '-1', '101', '1x', 'NaN'])('rejects invalid percentages %s', value => {
  expect(campsite(['10',value,'5','80','60','75'])).toBeNull();
});
test('no invented values from missing roads and no private road credit', () => {
  expect(mappedSite({elements:[]})).toEqual({});
  expect(mappedSite({elements:[{tags:{highway:'primary',access:'private'}},{tags:{natural:'wood'}}]})).toEqual({shade:60});
});
test('a failed source leaves other results available, including zero', async () => {
  const failed = async () => { throw Error('offline'); };
  expect(await loadSite(async () => ({gust:0}), failed)).toEqual({gust:0});
  expect(await loadSite(failed, async () => ({access:50}))).toEqual({access:50});
  expect(await loadSite(failed, failed)).toEqual({});
});

test('possible scores use extrema only for missing inputs, never invalid ones',()=>{
  expect(possibleScores(['20','','','','',''])).toEqual([16,88]);
  expect(possibleScores(['','','','','',''])).toBeNull();
  expect(possibleScores(['20','102','','','',''])).toBeNull();
  expect(possibleScores(['20','50','1','90','10','90'])).toBeNull();
});
