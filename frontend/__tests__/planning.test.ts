import { restore, resetChecks, progress } from '../lib/android/checklist';
import { water } from '../lib/android/water';

const items = [{id:17,text:'Custom',checked:true},{id:2,text:'Water',checked:false}];
test('restores custom items, deletions and progress even after deleting everything',()=>{
  expect(restore(JSON.stringify(items))).toEqual(items);
  expect(progress(items)).toBe(50);
  expect(restore('[]')).toEqual([]);
  expect(progress([])).toBe(0);
});
test('reset retains the edited list and clears checkmarks',()=>{
  expect(resetChecks(items)).toEqual([{...items[0],checked:false},items[1]]);
  expect(progress(resetChecks(items))).toBe(0);
});
test.each(['null','{','[{}]','[{"id":1,"checked":"yes","text":"a"}]'])('bad saved data is rejected %s',v=>{
  expect(restore(v)).toBeNull();
});
const trip={capacity:['40','30','20'],fill:['75','50','25'],people:'2',showers:['7','0'],minutes:'4',flow:'1.5'};
test('all fixtures draw fresh, shower goes to gray, individual frequency matters',()=>{
  const r=water(trip)!;
  expect(r.daily).toEqual([16,10,2]);
  expect(r.days).toEqual([30/16,1.5,7.5]);
  expect(r.left).toEqual([6,0,12]);
  expect(r.limit).toBe(1.5);
});
test('no showers and full waste tanks',()=>{
  expect(water({...trip,showers:['0','0']})?.daily).toEqual([10,4,2]);
  expect(water({...trip,fill:['100','0','100']})?.limit).toBe(0);
});
test.each([{people:'0'},{people:'1.1'},{capacity:['0','10','15']},{fill:['101','0','0']},{showers:['1']},{flow:'-1'},{minutes:''}])('invalid water entries %j',bad=>{
  expect(water({...trip,...bad})).toBeNull();
});
