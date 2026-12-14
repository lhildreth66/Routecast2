import { step, furnace } from '../lib/android/propane';
import { calcPropane } from '../app/hooks/usePropaneUsage';
test('bounds steps and rejects invalid numeric values',()=>{
  expect(step(24,1,1,24)).toBe(24);
  expect(step(0,-.5,0,10)).toBe(0);
  expect(step(1,.5,0,10)).toBe(1.5);
  expect(step(5,NaN,1,10)).toBe(5);
});
test('switching furnace off removes only furnace consumption',()=>{
  const base = { outsideTempF:25,nights:4,nightHours:8,rvLengthFt:30,people:2,showersPerDay:1,
    showerMinutes:5,waterHeaterMode:'propane' as const,tankSizeLb:40,tankFillPct:80,
    mealsPerDay:2,fridgeMode:'electric' as const,genHoursPerDay:0 };
  const on = calcPropane({...base,furnaceBTU:furnace(true,30000)});
  const off = calcPropane({...base,furnaceBTU:furnace(false,30000)});
  expect(off.breakdown.furnaceGalPerNight).toBe(0);
  expect(on.totalGalTrip-off.totalGalTrip).toBeCloseTo(4*on.breakdown.furnaceGalPerNight);
});
