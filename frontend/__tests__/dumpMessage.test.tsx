import React from 'react';
import renderer, {act} from 'react-test-renderer';
import {TouchableOpacity} from 'react-native';
import axios from 'axios';
import Dump from '../app/dump-station';

jest.mock('axios',()=>({post:jest.fn()}));
jest.mock('expo-router',()=>({useRouter:()=>({})}));
jest.mock('@expo/vector-icons',()=>({Ionicons:()=>null}));
jest.mock('react-native-safe-area-context',()=>({SafeAreaView:'View'}));
jest.mock('../contexts/AuthContext',()=>({useAuth:()=>({})}));
jest.mock('../lib/apiConfig',()=>({buildUrl:(p:string)=>p}));
jest.mock('../lib/components/LocationSearchBox',()=>()=>null);
jest.mock('../lib/components/InfoBanner',()=>()=>null);
jest.mock('../lib/useLocationSearch',()=>({useLocationSearch:()=>({lat:'36',lon:'-79'})}));

test('dump finder renders service failure detail instead of a no-stations message',async()=>{
  const detail='Dump station data service temporarily unavailable. Please try again in a few moments.';
  jest.mocked(axios.post).mockRejectedValueOnce({response:{status:503,data:{detail}}});
  let tree!:renderer.ReactTestRenderer;
  await act(async()=>{tree=renderer.create(<Dump/>);});
  const button=tree.root.findAllByType(TouchableOpacity).find(b=>b.props.onPress?.name==='searchDumpStations');
  await act(async()=>{await button!.props.onPress();});
  expect(JSON.stringify(tree.toJSON())).toContain(detail);
  expect(JSON.stringify(tree.toJSON())).not.toContain('No dump stations found');
  act(()=>tree.unmount());
});
