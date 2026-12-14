import { mapDetails, restrictionResponse, cleanStops, serviceKind, parkingDetails, stationName, within, serviceList } from '../lib/android/truck';
const stop={name:"Love's Travel Stop",brand:"Love's",latitude:36,longitude:-79,distance_miles:1};
test('hide duplicate brand, keep separate branches',()=>{
  const out=cleanStops([stop,{...stop,name:'Loves Travel Stop'}, {...stop,longitude:-79.1}]);
  expect(out).toHaveLength(2);
  expect(out[0].brand).toBeUndefined();
});
test('never infer truck washing from generic provider labels',()=>{
  expect(serviceKind({name:'Super Car Wash',service_type:'wash'})).toBeNull();
  expect(serviceKind({name:'Express Wash',service_type:'wash'})).toBeNull();
  expect(serviceKind({name:'Blue Beacon Truck Wash',service_type:'wash'})).toBe('wash');
  expect(serviceKind({name:'County Scale',service_type:'scale'})).toBe('scale');
  expect(serviceKind({name:'CAT Scale',service_type:'scale'})).toBe('cat');
  expect(serviceKind({name:'Truck Tires',service_type:'repair'})).toBe('tire');
  expect(serviceList([{name:'Truck Tires',service_type:'repair'}],'repair')).toHaveLength(0);
});
test('does not claim unknown fees are free or no reservation is required',()=>{
  expect(parkingDetails({address:'123 Main St'})).toEqual(['123 Main St','Fee unknown','Reservation policy unknown']);
  expect(parkingDetails({fee:'yes',reservation:'required'})).toContain('Reservation required');
  expect(parkingDetails({fee:'no',reservation:'yes'})).toContain('Free');
  expect(parkingDetails({fee:'yes',reservation:'yes'})).toContain('Paid');
});
test('no highway guessed, direction and reported road retained',()=>{
  expect(stationName({...stop,name:'Weigh Station',highway:'I-95',direction:'NB'})).toContain('I-95');
  expect(stationName({...stop,name:'Weigh Station'})).toContain('36.0000');
});
test('honors narrower selected radius',()=>{
  expect(within([stop,{...stop,distance_miles:27}],10)).toEqual([stop]);
});

test('only enriches an unambiguous facility match, never assigns fees from an adjacent lot',()=>{
  const match={tags:{name:stop.name,fee:'yes',reservation:'required','addr:housenumber':'9','addr:street':'Main St',hgv:'yes'}};
  expect(mapDetails(stop.name,[match],'parking')).toContain('9 Main St');
  expect(mapDetails(stop.name,[match],'parking')).toContain('Reservation required');
  expect(mapDetails(stop.name,[match,match],'parking')).toBeNull();
  expect(mapDetails('Other',[match],'parking')).toBeNull();
  expect(mapDetails(stop.name,[match],'service')).toContain('Truck access mapped');
  expect(mapDetails(stop.name,[{tags:{name:stop.name,'addr:street':'US 70'}}],'weigh')).toContain('US 70');
});

test('invalid provider responses never become a confirmed empty search',()=>{
  expect(restrictionResponse({}).message).toMatch(/unavailable/i);
  expect(restrictionResponse({restrictions:[null]}).message).toMatch(/unavailable/i);
  expect(restrictionResponse({restrictions:[],message:'Provider down'}).message).toBe('Provider down');
});
test('preserves distinct restrictions and original units at the same facility',()=>{
  // OSM way 23014443, Fort McHenry Tunnel, read Dec 14. Fixture only.
  const rows = [['weight','55 st'],['height',"14'6\""],['width',"11'"],['hazmat',undefined]].map(
    ([type,value])=>({...stop,type,value,restriction:type}));
  expect(restrictionResponse({restrictions:rows}).restrictions).toEqual(rows);
});
