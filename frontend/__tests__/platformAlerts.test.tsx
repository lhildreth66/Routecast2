import React from 'react';
import renderer, { act } from 'react-test-renderer';
import { Platform, TouchableOpacity } from 'react-native';
import Weather from '../app/weather-alerts';
import RouteAlerts from '../app/route-alerts';
import axios from 'axios';

let mockParams:Record<string,string>;
jest.mock('expo/virtual/env',()=>({env:{}}),{virtual:true});
jest.mock('expo-router',()=>({useLocalSearchParams:()=>mockParams}));
jest.mock('react-native-safe-area-context',()=>({SafeAreaView:'View',useSafeAreaInsets:()=>({top:44,bottom:30})}));
jest.mock('@expo/vector-icons',()=>({Ionicons:()=>null}));
jest.mock('../lib/apiConfig',()=>({buildUrl:(path:string)=>path}));
jest.mock('axios',()=>({get:jest.fn()}));

const original=Platform.OS;
let tree:renderer.ReactTestRenderer;
async function mount(os:string, screen:React.ReactElement, data:object) {
  Object.assign(Platform,{OS:os});
  mockParams={routeData:JSON.stringify(data),bridgeAlertsEnabled:'true'};
  await act(async()=>{tree=renderer.create(screen);});
  return JSON.stringify(tree.toJSON());
}
afterEach(()=>{
  act(()=>tree?.unmount());
  Object.assign(Platform,{OS:original});
  jest.clearAllMocks();
});
test('iOS bridge panel no longer shows a false green clear',async()=>{
  const text=await mount('ios',<Weather/>,{});
  // Weather hazards can still read "All Clear"; the bridge panel must not when nothing was checked.
  expect(text.match(/All Clear!/g)).toHaveLength(1);
  expect(text).toContain('Clearance not verified');
  expect(text).toContain('"paddingTop":52');
});
test('Android missing bridge and weather checks never display green clearance',async()=>{
  const text=await mount('android',<Weather/>,{hazard_status:'error',bridge_check_succeeded:false});
  expect(text).not.toContain('All Clear!');
  expect(text).toContain('Clearance not verified');
  const title=tree.root.findAll(n=>n.props.children==='Clearance not verified')[0];
  expect(Object.assign({},...title.props.style).color).toBe('#f59e0b');
});
test('Android bridge warnings work without generic trucker warnings',async()=>{
  await mount('android',<Weather/>,{bridge_clearance_alerts:[{warning:'Bridge fixture warning'}]});
  const card=tree.root.findAllByType(TouchableOpacity)[0];
  act(()=>card.props.onPress());
  expect(JSON.stringify(tree.toJSON())).toContain('Bridge fixture warning');
});
test('regular Android route alert lookup fails closed when route context expires',async()=>{
  jest.mocked(axios.get).mockResolvedValueOnce({data:{status:'error',alerts:[]}});
  const text=await mount('android',<RouteAlerts/>,{id:'r',hazard_status:'pending'});
  expect(text).not.toContain('All Clear!');
  expect(text).toContain('Current alerts unavailable');
});
test('iOS ignores Android notification parameters and keeps the original empty route copy',async()=>{
  Object.assign(Platform,{OS:'ios'});
  mockParams={noticeKey:'unrelated'};
  await act(async()=>{tree=renderer.create(<RouteAlerts/>);});
  expect(axios.get).not.toHaveBeenCalled();
  expect(JSON.stringify(tree.toJSON())).toContain('All Clear!');
});
