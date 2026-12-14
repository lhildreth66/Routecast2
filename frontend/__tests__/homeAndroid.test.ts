import { heightFt, routeFields, savedKey, mergeRoutes } from '../lib/android/home';

test('13 ft 6 in is 13.5 decimal feet, preserving fractional inches',()=>{
  expect(heightFt('13','6')).toBe(13.5);
  expect(heightFt('12','4.5')).toBe(12.375);
});
test.each([['','0'],['13',''],['13.6','0'],['12','12'],['12','-1'],['0','0'],['12x','2']])('rejects %s feet %s inches',(ft,i)=>{
  expect(heightFt(ft,i)).toBeNull();
});
const saved={origin:' A ',destination:' B ',id:'1',created_at:'2026-10-01'};
test('selection clears prior GPS and missing stops',()=>{
  expect(routeFields(saved)).toEqual({origin:'A',destination:'B',coords:null,current:false,stops:[]});
  expect(routeFields({...saved,origin:'Current Location'})).toBeNull();
});
test('preserves local-only routes, newer stops, unique account keys',()=>{
  const newer={...saved,created_at:'2026-10-02',stops:[{type:'fuel',location:'C'}]};
  const other={...saved,id:'2',destination:'D'};
  expect(mergeRoutes([saved,other],[newer])).toEqual([newer,other]);
  expect(savedKey('favorites','one')).not.toBe(savedKey('favorites','two'));
});
