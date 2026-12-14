import React, { useState } from 'react';
import { Text, View } from 'react-native';
import { useLocationSearch } from '../useLocationSearch';
import LocationSearchBox from '../components/LocationSearchBox';
import { Page, Field, Button, s } from './ui';
import { localWind, decimal } from './site';
import { compass } from './sunWind';

export default function Wind() {
  const loc = useLocationSearch('windShelterLoc');
  return <Page title="Wind Shelter">
    <View style={s.card}>
      <LocationSearchBox {...loc}/>
      <Text style={s.note}>This lookup sends the selected point to the US National Weather Service. You can also enter observed wind below.</Text>
    </View>
    <Conditions key={loc.lat+','+loc.lon} lat={loc.lat} lon={loc.lon}/>
  </Page>;
}

function Conditions({lat,lon}:{lat:string;lon:string}) {
  const [angle,setAngle]=useState('');
  const [gust,setGust]=useState('');
  const [busy,setBusy]=useState(false);
  const [note,setNote]=useState('');
  async function lookup() {
    setBusy(true);
    setNote('');
    const wind = await localWind(lat,lon).catch(()=>null);
    setAngle(String(wind?.direction ?? ''));
    setGust(String(wind?.gust ?? ''));
    setNote(wind?.gust != null && wind.direction != null ? 'Current period NWS forecast. Verify conditions at your site.' :
      'Incomplete or unavailable NWS forecast. Fill missing fields from local observations.');
    setBusy(false);
  }
  const degrees = decimal(angle,360);
  const dir = compass(degrees);
  const speed = decimal(gust);
  return <>
    <Button disabled={busy || !lat || !lon} onPress={lookup} label={busy?'Checking…':'Look up local wind'}/>
    {!busy && <View style={s.card}>
      {!!note && <Text style={s.note}>{note}</Text>}
      <Field label="Wind from (0–360°)" value={angle} set={v=>{setAngle(v);setNote('Manual entry');}}/>
      <Field label="Gust (mph)" value={gust} set={v=>{setGust(v);setNote('Manual entry');}}/>
      {dir && Number.isFinite(speed) ? speed === 0 ? <Text style={s.body}>No gust reported.</Text> : <>
        <View accessibilityLabel={'Wind from '+dir} style={{width:166,height:166,alignSelf:'center',borderRadius:83,borderWidth:1,borderColor:'#64748b',alignItems:'center',justifyContent:'center'}}>
          <Text style={[s.heading,{position:'absolute',top:5}]}>N</Text>
          <Text style={[s.heading,{position:'absolute',bottom:5}]}>S</Text>
          <Text style={[s.heading,{position:'absolute',left:8}]}>W</Text>
          <Text style={[s.heading,{position:'absolute',right:8}]}>E</Text>
          <Text style={{fontSize:62,color:'#22d3ee',transform:[{rotate:degrees+'deg'}]}}>↑</Text>
        </View>
        <Text style={s.heading}>Wind from {dir} · {degrees}° · {speed} mph</Text>
        <Text style={s.body}>The arrow points toward the source of the wind. Wind travels toward {compass((degrees+180)%360)}.</Text>
        <Text style={s.warning}>{speed>=35?'High':speed>=15?'Moderate':'Low'} gust band in the RouteCast model. This does not establish safe parking conditions.</Text>
        <Text style={s.note}>Terrain and tree cover have not been measured. No shelter or wind reduction is assumed.</Text>
      </> : <Text style={s.warning}>Enter a bearing from 0 to 360 and a nonnegative gust speed.</Text>}
    </View>}
  </>;
}
