import { californiaStations } from '../lib/android/caltrans.android';
import { californiaStations as otherPlatforms } from '../lib/android/caltrans';

test('all Caltrans points are unique and none imply live status',()=>{
  const all=californiaStations(37,-120,1000);
  expect(all).toHaveLength(53);
  expect(new Set(all.map(x=>x.latitude+','+x.longitude)).size).toBe(53);
  expect(all.filter(x=>x.highway)).toHaveLength(52);
  expect(all.every(x=>x.status==='unknown' && !x.bypass_available && x.direction)).toBe(true);
  expect(all.every((x,i)=>!i || x.distance_miles>=all[i-1].distance_miles)).toBe(true);
});
test('known Little River point and bounded search',()=>{
  const stations=californiaStations(41.015355,-124.107715,1);
  expect(stations).toHaveLength(1);
  expect(stations[0]).toMatchObject({name:'LITTLE RIVER',direction:'Southbound',highway:'Route 101',distance_miles:0});
  expect(californiaStations(36,-79,100)).toEqual([]);
  expect(californiaStations(NaN,-120,1000)).toEqual([]);
});
test('default platform module contains no Android inventory',()=>{
  expect(otherPlatforms(37,-120,1000)).toEqual([]);
});
