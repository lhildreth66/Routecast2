import React,{useState} from 'react';
import {View,Text} from 'react-native';
import {mapDetails} from './truck';
import {queryMap} from './site';
import {Button,s} from './ui';

type Props = {place:{name:string;latitude:number;longitude:number};kind:'parking'|'weigh'|'service'};
export default function Facility({place,kind}:Props) {
  const [message,set]=useState('');
  const [busy,loading]=useState(false);
  async function lookup() {
    loading(true);
    const center=place.latitude.toFixed(5)+','+place.longitude.toFixed(5);
    const tag = kind==='parking' ? '[amenity=parking]' : '';
    try {
      const data=await queryMap('[out:json][timeout:6];nwr[name]'+tag+'(around:100,'+center+');out tags;');
      const details=mapDetails(place.name,data,kind);
      set(details ? details.join('\n') : 'No unique name match within 100 m. Confirm with the facility.');
    } catch { set('Map unavailable. Confirm with the facility.'); }
    finally { loading(false); }
  }
  return <View style={{gap:8,paddingVertical:10}}>
    <Button label={busy?'Checking…':'Check facility on OpenStreetMap'} onPress={lookup} disabled={busy}/>
    <Text style={s.note}>Uses facility coordinates and matching names. © OpenStreetMap contributors</Text>
    {!!message && <Text style={s.body}>{message}</Text>}
  </View>;
}
