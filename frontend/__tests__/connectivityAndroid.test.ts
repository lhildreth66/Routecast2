import {nearest, sky, mapQuery, features} from '../lib/android/connectivity';
const tower=(lon:number,operator:string)=>({lat:0,lon,tags:{operator,'communication:mobile_phone':'yes'}});
test('uses selected point and explicit carrier, skips closer unknown towers',()=>{
  const data=[tower(.02,'Verizon Wireless'),tower(.01,'AT&T'),tower(.001,'Unknown'),tower(.05,'T-Mobile US')];
  expect(nearest(data,0,0,'Verizon')).toBeCloseTo(2.224,2);
  expect(nearest(data,0,0,'AT&T')).toBeCloseTo(1.112,2);
  expect(nearest(data,0,.04,'T-Mobile')).toBeCloseTo(1.112,2);
});
test('no fabricated distance for missing or disabled signals',()=>{
  expect(nearest([],0,0,'Verizon')).toBeNull();
  expect(nearest([{lat:0,lon:0,tags:{operator:'Verizon','communication:mobile_phone':'no'}}],0,0,'Verizon')).toBeNull();
});
test('GPS location drives a nearby obstacle query',()=>{
  expect(mapQuery(37,-82,'sky')).toContain('around:75,37.0000,-82.0000');
  expect(features([{tags:{building:'yes'}},{tags:{natural:'tree'}}])).toEqual(['buildings','trees']);
});
test('requires all directions and handles overhead and north obstructions',()=>{
  expect(sky([1,0,0,0,0])).toContain('North');
  expect(sky([0,0,0,0,2])).toContain('Overhead');
  expect(sky([0,0,0,0,0])).toContain('No visible');
  expect(sky([0,0,-1,0,1])).toBeNull();
});
