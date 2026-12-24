import { bridgePanel } from '../app/utils/bridgeClearance';
import { restrictionMessage } from '../app/utils/truckRestrictions';
import { checksFor } from '../lib/android/sources';

test('Android distinguishes a skipped bridge check from confirmed clearance',()=>{
  expect(bridgePanel('android',false,false,false,0)).toBe('not_checked');
  expect(bridgePanel('android',false,undefined,undefined,1)).toBe('not_checked');
  expect(bridgePanel('android',false,true,false,1)).toBe('could_not_verify');
  expect(bridgePanel('android',false,true,true,0)).toBe('confirmed_clear');
});
test.each(['ios','web'])('%s now uses the same honest clearance states as Android — no false clear',os=>{
  // iOS/web used to collapse these into green "All Clear" legacy states; they must not anymore.
  expect(bridgePanel(os,false,true,false,1)).toBe('could_not_verify');
  expect(bridgePanel(os,false,true,true,0)).toBe('confirmed_clear');
  expect(bridgePanel(os,false,false,false,0)).toBe('not_checked');
  expect(bridgePanel(os,true,false,false,0)).toBe('has_alerts');
  expect(restrictionMessage(os,[], 'Provider offline')).toMatch(/^No truck restrictions found/);
  expect(restrictionMessage(os,undefined,'Provider offline')).toBe('');
  expect(restrictionMessage(os,[{}],'Provider offline')).toBe('');
});
test('Android keeps provider failure details',()=>{
  expect(restrictionMessage('android',[],'Provider offline')).toBe('Provider offline');
});
test('official verification links are fixed and never include driver coordinates',()=>{
  expect(checksFor('parking').map(x=>x.label).join(' ')).toMatch(/Pilot/);
  expect(checksFor('service').map(x=>x.label).join(' ')).toMatch(/CAT Scale/);
  expect(checksFor('weigh').every(x=>new URL(x.url).hostname.endsWith('.gov'))).toBe(true);
  for(const kind of ['weigh','parking','service'] as const)
    for (const x of checksFor(kind)) expect(x.url).toMatch(/^https:\/\/[^?]+$/);
});
