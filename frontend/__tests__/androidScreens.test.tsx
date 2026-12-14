import React from 'react';
import renderer,{act} from 'react-test-renderer';
import {Platform,TouchableOpacity,Text,TextInput} from 'react-native';
import axios from 'axios';
import storage from '@react-native-async-storage/async-storage';
import {notices} from '../lib/android/pushRoute';
import Alerts from '../app/route-alerts';
import Campsite from '../lib/android/Campsite';
import Checklist from '../app/camp-prep-checklist';

jest.mock('expo/virtual/env',()=>({env:{}}),{virtual:true});
jest.mock('axios',()=>({get:jest.fn(),post:jest.fn()}));
jest.mock('expo-router',()=>({useRouter:()=>({}),useLocalSearchParams:()=>({noticeKey:'saved'})}));
jest.mock('@expo/vector-icons',()=>({Ionicons:()=>null}));
jest.mock('react-native-safe-area-context',()=>({SafeAreaView:'View',useSafeAreaInsets:()=>({top:40,bottom:24})}));
jest.mock('../contexts/AuthContext',()=>({useAuth:()=>({user:{user_id:'u'}})}));
jest.mock('../lib/apiConfig',()=>({buildUrl:(p:string)=>p}));
jest.mock('../lib/components/LocationSearchBox',()=>()=>null);
jest.mock('../lib/useLocationSearch',()=>({useLocationSearch:()=>({lat:'36',lon:'-79'})}));
jest.mock('@react-native-async-storage/async-storage',()=>({getItem:jest.fn(),setItem:jest.fn(async()=>{})}));

let tree:renderer.ReactTestRenderer;
const original = Platform.OS;
beforeEach(()=>{
  Object.assign(Platform,{OS:'android'});
  notices.set('saved',{identifier:'1',title:'Saved alert',body:'Original message',routeId:'r1',alertId:'b'});
});
afterEach(()=>{
  act(()=>tree?.unmount());
  Object.assign(Platform,{OS:original});
  notices.clear();
  jest.clearAllMocks();
});
const content=()=>JSON.stringify(tree.toJSON());
async function press(label:string) {
  const button = tree.root.findAllByType(TouchableOpacity).find(b=>
    b.findAllByType(Text).some(t=>t.props.children===label));
  await act(async()=>{await button!.props.onPress();});
}

test('notification opens the selected live warning and retains original content',async()=>{
  jest.mocked(axios.get).mockResolvedValueOnce({data:{alerts:[
    {id:'a',event:'Flood Advisory',description:'Unselected detail'},
    {id:'b',event:'Wind Warning',description:'Selected detail'},
  ]}});
  await act(async()=>{tree=renderer.create(<Alerts/>);});
  expect(axios.get).toHaveBeenCalledWith('route/weather/alerts/r1',expect.anything());
  expect(content()).toContain('Selected detail');
  expect(content()).toContain('Original message');
  expect(content()).not.toContain('Unselected detail');
});
test('expired context preserves original notification without false clearance',async()=>{
  jest.mocked(axios.get).mockResolvedValueOnce({data:{status:'error',alerts:[]}});
  await act(async()=>{tree=renderer.create(<Alerts/>);});
  expect(content()).toContain('Original message');
  expect(content()).not.toContain('All Clear');
});
test('Campsite shows the possible score range and accepts missing observations after a map failure',async()=>{
  jest.useFakeTimers();
  try {
    jest.setSystemTime(Date.parse('2026-12-14T12:30:00Z'));
    jest.mocked(axios.get).mockResolvedValueOnce({data:{properties:{forecastGridData:'https://api.weather.gov/gridpoints/RAH/test'}}})
      .mockResolvedValueOnce({data:{properties:{windGust:{uom:'wmoUnit:km_h-1',values:[
        {validTime:'2026-12-14T12:00:00+00:00/PT1H',value:35.188}]}}}});
    jest.mocked(axios.post).mockRejectedValue(Error('offline'));
    await act(async()=>{tree=renderer.create(<Campsite/>);});
    await press('Look up conditions');
    expect(content()).toContain('21.9 mph');
    expect(content()).toContain('Possible score');
    const fields=tree.root.findAllByType(TextInput);
    expect(fields[1].props.value).toBe('');
    for(const f of fields.slice(1)) act(()=>f.props.onChangeText('20'));
    await press('Calculate score');
    expect(content()).toContain('Passability');
    expect(content()).not.toContain('Possible score');
  } finally {jest.useRealTimers();}
});
test('checklist restores before writing and saves a toggle under the same user key',async()=>{
  jest.mocked(storage.getItem).mockResolvedValueOnce('[{"id":99,"text":"My item","checked":true}]');
  await act(async()=>{tree=renderer.create(<Checklist/>);});
  expect(storage.setItem).not.toHaveBeenCalled();
  await press('My item');
  expect(storage.setItem).toHaveBeenCalledWith('camp-prep:v1:u','[{"id":99,"text":"My item","checked":false}]');
});
