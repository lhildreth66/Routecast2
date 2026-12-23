import React,{useState} from 'react';
import {View,Text,TouchableOpacity,Linking,Alert} from 'react-native';
import LocationSearchBox from '../components/LocationSearchBox';
import {useLocationSearch} from '../useLocationSearch';
import {Page,Button,s} from './ui';
import {queryMap} from './site';
import {carriers,Carrier,nearest,mapQuery,Point} from './connectivity';

function Choices({labels,value,choose}:{labels:string[];value:number;choose:(n:number)=>void}) {
  return <View style={s.row}>{labels.map((label,i)=><TouchableOpacity key={label}
    accessibilityRole="radio" accessibilityState={{selected:value===i}} onPress={()=>choose(i)}
    style={[s.button,{backgroundColor:value===i?'#0e7490':'#26364b',padding:10}]}>
    <Text style={s.body}>{label}</Text>
  </TouchableOpacity>)}</View>;
}
export default function Connections() {
  const loc = useLocationSearch('connectivityLoc');
  return <Page title="Connectivity">
    <View style={s.card}><LocationSearchBox {...loc}/></View>
    <Lookup key={[loc.lat,loc.lon].join('/')} lat={loc.lat} lon={loc.lon}/>
  </Page>;
}

function Lookup({lat,lon}:{lat:string;lon:string}) {
  const names=Object.keys(carriers) as Carrier[];
  const [index,pick]=useState(0);
  const [data,set]=useState<Point[]>();
  const [status,update]=useState('');
  const carrier = names[index];
  const km = data ? nearest(data,+lat,+lon,carrier) : null;
  const validLocation = lat.trim() !== '' && lon.trim() !== '' &&
    Number.isFinite(Number(lat)) && Number.isFinite(Number(lon)) &&
    Math.abs(Number(lat)) <= 90 && Math.abs(Number(lon)) <= 180;
  async function lookup() {
    if (!validLocation) {
      update('Choose a location or tap Use My Location before searching.');
      return;
    }
    update('Checking…');
    set(undefined);
    try {
      set(await queryMap(mapQuery(+lat,+lon,'cell')));
      update('');
    } catch { update('OpenStreetMap lookup failed. No coverage conclusion is available. You can still check the carrier or FCC coverage maps below.'); }
  }
  function open(url:string) {
    Linking.openURL(url).catch(()=>Alert.alert('Unable to open map',url));
  }
  return <>
    <View style={s.card}>
      <Choices labels={names} value={index} choose={pick}/>
      <Text style={s.note}>Lookup sends this point to OpenStreetMap Overpass. Map records may be incomplete or outdated. © OpenStreetMap contributors</Text>
      <Button label="Find mapped cellular sites" disabled={!validLocation || status==='Checking…'} onPress={lookup}/>
      {!!status && <Text style={s.warning}>{status}</Text>}
      {data && <Text style={s.body}>{km == null ?
        'No matching '+carrier+' operator record within 10 km. Coverage unknown.' :
        'Closest mapped '+carrier+' mobile site in this search · '+km.toFixed(2)+' km straight line.'}</Text>}
      <>
        <Text style={s.note}>Site proximity cannot predict bars. Check your selected location on a carrier or FCC map for modeled outdoor coverage. Enter the location on the map.</Text>
        <Button label={'Open '+carrier+' coverage map'} onPress={()=>open(carriers[carrier])}/>
        <Button label="Compare carriers on the FCC map" onPress={()=>open('https://broadbandmap.fcc.gov/home')}/>
      </>}
    </View>

  </>;
}
