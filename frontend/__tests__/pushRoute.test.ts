import { readTap, listenForAlerts, prioritize } from '../lib/android/pushRoute';

const response = (data:any,identifier='1') => ({actionIdentifier:'default',notification:{request:{
  identifier,content:{title:'Warning',body:'Details',data}
}}});
const tap = response({type:'critical_route_alert_summary',routeId:'r-1',alertIds:['a','b']});
test.each(['critical_route_alert','critical_route_alert_summary','route_alert'])('recognizes %s',type=>{
  expect(readTap(response({type,route_id:'abc',alertId:'z',expandedBody:'Full'}),'default')).toMatchObject({routeId:'abc',alertId:'z',body:'Full'});
});
test('handles summary ids, missing context, invalid routes and unrelated messages',()=>{
  expect(readTap(tap,'default')?.alertId).toBe('a');
  expect(readTap(response({type:'route_alert',routeId:'../x'}),'default')?.routeId).toBe('');
  expect(readTap(response({type:'other',url:'https://example.com'}),'default')).toBeNull();
  expect(readTap(tap,'dismiss')).toBeNull();
});
test.each([true,false])('delivers cold or live response once, cold=%s', cold=>{
  let send!:(r:any)=>void;
  const remove=jest.fn(), open=jest.fn(), clear=jest.fn();
  const stop=listenForAlerts({DEFAULT_ACTION_IDENTIFIER:'default',
    addNotificationResponseReceivedListener:fn=>{send=fn;return {remove};},
    getLastNotificationResponse:()=>cold ? tap : null,clearLastNotificationResponse:clear},open);
  send(tap); send(tap);
  expect(open).toHaveBeenCalledTimes(1);
  expect(clear).toHaveBeenCalledTimes(1);
  send(response({type:'route_alert'},'2'));
  expect(open).toHaveBeenCalledTimes(2);
  stop(); expect(remove).toHaveBeenCalled();
});
test('prioritizes the selected warning and keeps other alerts',()=>{
  const data=[{id:'b'},{alert_id:'a'}];
  expect(prioritize(data,'a')).toEqual([data[1],data[0]]);
});
