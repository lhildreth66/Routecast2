import React, { useState } from 'react';
import { View, Text } from 'react-native';
import LocationSearchBox from '../components/LocationSearchBox';
import { useLocationSearch } from '../useLocationSearch';
import { possibleScores, campsite, loadSite, localWind, nearby } from './site';
import { Page, Field, Button, s } from './ui';

const names = ['Wind gust (mph)','Shade (%)','Ground slope (%)','Road access (%)','Cell signal (%)','Road passability (%)'];
const factors = ['Wind','Shade','Slope','Access','Signal','Passability'];

export default function Campsite() {
  const location = useLocationSearch('campsiteIndexLoc');
  const [auto,setAuto] = useState(true);
  return <Page title="Campsite Index">
    <Button label={auto ? 'Switch to manual entry' : 'Switch to automatic lookup'} onPress={()=>setAuto(!auto)}/>
    {auto && <View style={s.card}>
      <Text style={s.heading}>Automatic lookup</Text>
      <LocationSearchBox {...location}/>
      <Text style={s.note}>This lookup sends the selected point to the US National Weather Service and OpenStreetMap Overpass. Check estimates against the site before scoring.</Text>
    </View>}
    <Factors key={auto ? location.lat+','+location.lon : 'manual'} auto={auto} lat={location.lat} lon={location.lon}/>
  </Page>;
}

function Factors({auto,lat,lon}:{auto:boolean;lat:string;lon:string}) {
  const [values,set] = useState<string[]>(Array(6).fill(''));
  const [report,reportSet] = useState<string>();
  const [busy,loading] = useState(false);
  const [show,display] = useState(false);
  const result = campsite(values);
  const range = auto && !busy ? possibleScores(values) : null;
  async function lookup() {
    loading(true);
    display(false);
    const x = await loadSite(()=>localWind(lat,lon),()=>nearby(lat,lon));
    set([x.gust,x.shade,undefined,x.access,undefined,undefined].map(v=>v == null ? '' : String(v)));
    reportSet([
      x.gust == null ? 'Wind forecast unavailable.' : 'NWS gust forecast '+x.gust+' mph.',
      x.shade == null ? 'Shade unknown.' : 'Nearby mapped trees suggest some shade (60% estimate).',
      x.access == null ? 'Access unknown.' : 'Mapped road class suggests '+x.access+'% access.',
      'Map estimates use features within 200 m © OpenStreetMap contributors. Confirm access on site.',
    ].join(' '));
    loading(false);
  }
  return <>
    {auto && <Button disabled={busy || !lat || !lon} label={busy ? 'Checking sources…' : report ? 'Look up again and reset entries' : 'Look up conditions'} onPress={lookup}/>}
    {!busy && report && <Text style={s.body}>{report}</Text>}
    {range && <View style={s.card}>
      <Text style={s.heading}>Possible score · {range[0]}–{range[1]} / 100</Text>
      <Text style={s.note}>This range covers the lowest and highest scores possible with the missing fields. Add observations below to narrow it.</Text>
    </View>}
    {!busy && (!auto || report) && <View style={s.card}>
      <Text style={s.heading}>{auto ? 'Review and fill missing values' : 'Manual conditions'}</Text>
      <Text style={s.note}>Enter observed slope and shade. Rate road access, signal and passability from 0 (none) to 100 (excellent). No defaults for missing measurements.</Text>
      {names.map((label,i)=><Field key={label} label={label} value={values[i]} set={v=>{
        set(values.map((old,j)=>i === j ? v : old)); display(false);
      }}/>)}
      <Button disabled={busy} label="Calculate score" onPress={()=>display(true)}/>
      {show && (!result ? <Text style={s.warning}>Fill all six fields with nonnegative numbers. Ratings and shade must be 0–100.</Text> :
        <View style={s.card}>
          <Text style={s.title}>{result.score}/100</Text>
          {result.parts.map((n,i)=><Text style={s.body} key={i}>{factors[i]} · {n.toFixed(1)} / 100</Text>)}
          <Text style={s.note}>Wind and passability count 20% each. Other factors count 15% each. A score cannot confirm road safety.</Text>
        </View>)}
    </View>}
  </>;
}
