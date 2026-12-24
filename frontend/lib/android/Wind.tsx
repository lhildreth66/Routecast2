import React, { useState } from 'react';
import { Text, View } from 'react-native';
import { useLocationSearch } from '../useLocationSearch';
import LocationSearchBox from '../components/LocationSearchBox';
import { Page, Field, Button, s } from './ui';
import { decimal } from './site';
import { compass } from './sunWind';
import {
  localForecast, directionShift, overnightGusts, exposure, gustBand, awningAdvice,
  SIDE_TEXT, SHELTER_NOTE, SHIFT_DEGREES, GUST_RISE_MPH, fmtTime, dirText, Forecast,
} from './windShelter';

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

const num = (v?: number) => v === undefined ? '' : String(v);

function Conditions({lat,lon}:{lat:string;lon:string}) {
  const [angle,setAngle]=useState('');
  const [sustained,setSustained]=useState('');
  const [gust,setGust]=useState('');
  const [heading,setHeading]=useState('');
  const [forecast,setForecast]=useState<Forecast|null>(null);
  const [manual,setManual]=useState(false);
  const [busy,setBusy]=useState(false);
  const [note,setNote]=useState('');
  async function lookup() {
    setBusy(true);
    setNote('');
    const f = await localForecast(lat,lon).catch(()=>null);
    const now = f?.hours[0];
    setForecast(f);
    setManual(false);
    setAngle(num(now?.direction));
    setSustained(num(now?.sustained));
    setGust(num(now?.gust));
    setNote(!f ? 'The NWS forecast is unavailable right now. Enter wind you observe at your site, or try again.' :
      now?.direction !== undefined && now?.sustained !== undefined && now?.gust !== undefined ?
      'Current hour of the NWS forecast. Verify conditions at your site.' :
      'The NWS forecast is missing some values for this hour. Fill them from local observations.');
    setBusy(false);
  }
  const edit = (set:(v:string)=>void) => (v:string) => { set(v); setManual(true); };
  const from = decimal(angle,360);
  const speed = sustained.trim() ? decimal(sustained) : undefined;
  const gusts = gust.trim() ? decimal(gust) : undefined;
  const rv = heading.trim() ? decimal(heading,360) : undefined;
  const valid = compass(from) && speed !== undefined && Number.isFinite(speed) &&
    (gusts === undefined || Number.isFinite(gusts)) && (rv === undefined || Number.isFinite(rv));
  return <>
    <Button disabled={busy || !lat || !lon} onPress={lookup} label={busy?'Checking…':'Look up local wind'}/>
    {!busy && <View style={s.card}>
      {manual ? <Text style={s.note}>Manual entry.{forecast ? ' The forecast trend is hidden because these values no longer match the forecast.' : ''}</Text> :
        !!note && <Text style={s.note}>{note}</Text>}
      {forecast?.updated !== undefined && <Text style={s.note}>NWS forecast updated {fmtTime(forecast.updated)}</Text>}
      {forecast && forecast.updated === undefined && <Text style={s.note}>NWS forecast update time not provided.</Text>}
      <Field label="Wind from (0–360°)" value={angle} set={edit(setAngle)}/>
      <Field label="Sustained wind (mph)" value={sustained} set={edit(setSustained)}/>
      <Field label="Gusts (mph, leave blank if unknown)" value={gust} set={edit(setGust)}/>
      <Field label="Your RV's nose points (0–360°, optional)" value={heading} set={setHeading}/>
      {valid ? <Guidance from={from} speed={speed as number} gust={gusts} heading={rv as number|undefined}
        forecast={manual ? null : forecast}/> :
        <Text style={s.warning}>Enter a wind direction from 0 to 360 and a sustained speed of 0 or more. Gusts and RV heading must be numbers if entered.</Text>}
    </View>}
  </>;
}

function Guidance({from,speed,gust,heading,forecast}:{from:number;speed:number;gust?:number;heading?:number;forecast:Forecast|null}) {
  const suggested = Math.round(from) % 360;
  const actual = heading === undefined ? null : exposure(from, heading);
  const awningSide = actual?.windward === 'right' ? 'windward' : actual?.windward === 'left' ? 'leeward' : null;
  const shift = forecast ? directionShift(forecast.hours, from) : null;
  const night = forecast ? overnightGusts(forecast.hours, forecast.hours[0].at, gust) : null;
  return <>
    <Text style={s.heading}>Wind from {dirText(from)}</Text>
    <Text style={s.body}>Sustained {speed} mph · {gust === undefined ? 'gusts not available' : 'gusts ' + gust + ' mph'}</Text>
    {gust !== undefined && gust > 0 && <Text style={s.warning}>{gustBand(gust)} gust band in the RouteCast model.</Text>}

    <Diagram from={from} heading={heading ?? suggested} yours={heading !== undefined}/>

    <Text style={s.heading}>Suggested orientation</Text>
    <Text style={s.body}>Point the nose toward {dirText(suggested)}, into the wind. This keeps the narrow front facing the wind and the long sides out of a direct crosswind.</Text>
    <Text style={s.body}>Parked this way, the windward side is the {SIDE_TEXT.front} and the leeward side is the {SIDE_TEXT.rear}.</Text>
    {actual && <>
      <Text style={s.heading}>Your heading ({dirText(heading as number)})</Text>
      <Text style={s.body}>Windward side: {SIDE_TEXT[actual.windward]}. Leeward side: {SIDE_TEXT[actual.leeward]}.</Text>
      {actual.broadside && <Text style={s.warning}>The long side of the RV faces the wind.</Text>}
    </>}

    <Text style={s.heading}>Awning</Text>
    {awningAdvice(gust, awningSide).map(line => <Text key={line} style={s.body}>{line}</Text>)}
    {heading !== undefined && <Text style={s.note}>Assumes the awning is on the passenger side, as on most US RVs.</Text>}

    {forecast && <>
      <Text style={s.heading}>Next hours (NWS forecast)</Text>
      <Text style={shift ? s.warning : s.body}>{shift ?
        `Wind is forecast to turn to ${dirText(shift.to)} by ${fmtTime(shift.at)}, a change of ${SHIFT_DEGREES}° or more. Your windward side may change.` :
        'No direction change of ' + SHIFT_DEGREES + '° or more is forecast in the next 12 hours.'}</Text>
      <Text style={night?.increasing ? s.warning : s.body}>{!night ? 'No overnight gust values are in the forecast.' :
        night.increasing ? `Gusts are forecast to rise to ${night.gust} mph overnight (around ${fmtTime(night.at)}), ${night.rise} mph above now.` :
        `Highest overnight gust in the forecast: ${night.gust} mph around ${fmtTime(night.at)}.` +
        (night.rise === undefined ? '' : ` No rise of ${GUST_RISE_MPH} mph or more from now.`)}</Text>
    </>}
    <Text style={s.note}>{SHELTER_NOTE}</Text>
  </>;
}

// Top-down view. Arrow comes in from the wind's source; the RV outline shows the nose.
function Diagram({from,heading,yours}:{from:number;heading:number;yours:boolean}) {
  const size = 190;
  const full = {position:'absolute' as const, width:size, height:size, alignItems:'center' as const};
  return <View accessibilityLabel={`Diagram: wind from ${dirText(from)}; ${yours ? 'your RV' : 'suggested RV'} nose toward ${dirText(heading)}`}
    style={{width:size,height:size,alignSelf:'center',borderRadius:size/2,borderWidth:1,borderColor:'#64748b',marginVertical:8}}>
    <Text style={[s.heading,{position:'absolute',top:4,alignSelf:'center'}]}>N</Text>
    <Text style={[s.heading,{position:'absolute',bottom:4,alignSelf:'center'}]}>S</Text>
    <Text style={[s.heading,{position:'absolute',left:8,top:size/2-12}]}>W</Text>
    <Text style={[s.heading,{position:'absolute',right:8,top:size/2-12}]}>E</Text>
    <View style={[full,{transform:[{rotate:from+'deg'}]}]}>
      <Text style={{marginTop:18,fontSize:30,color:'#22d3ee'}}>↓</Text>
    </View>
    <View style={[full,{justifyContent:'center',transform:[{rotate:heading+'deg'}]}]}>
      <View style={{width:34,height:78,borderRadius:6,borderWidth:2,borderColor:yours?'#fbbf24':'#4ade80',alignItems:'center'}}>
        <Text style={{fontSize:14,color:yours?'#fbbf24':'#4ade80'}}>▲</Text>
      </View>
    </View>
  </View>;
}
