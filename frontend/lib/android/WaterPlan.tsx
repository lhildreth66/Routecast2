import React, {useState} from 'react';
import {View,Text} from 'react-native';
import axios from 'axios';
import {useAuth} from '../../contexts/AuthContext';
import {buildUrl} from '../apiConfig';
import {classifyPremiumError} from '../../app/utils/premiumScreenErrors';
import {Button,Field,Page,s} from './ui';
import {water,Trip} from './water';

const tanks = ['Fresh','Gray','Black'];
export default function Water() {
  const {accessToken} = useAuth();
  const [t,set] = useState<Trip>({capacity:['40','30','20'],fill:['100','0','0'],people:'2',showers:['2','2'],flow:'1.5',minutes:'4'});
  const [busy,loading]=useState(false);
  const [error,fail]=useState('');
  const [approved,approve]=useState<Trip>();
  const result = approved === t ? water(t) : null;
  function change(values:Partial<Trip>) {
    approve(undefined);
    fail('');
    set({...t,...values});
  }
  function entry(key:'capacity'|'fill'|'showers',i:number,label:string) {
    return <Field key={key+i} label={label} value={t[key][i]}
      set={v=>change({[key]:t[key].map((old,j)=>i===j?v:old)})}/>;
  }
  async function calculate() {
    const estimate=water(t);
    if (!estimate) return fail('Enter positive whole tank sizes and people, fills from 0 to 100, nonnegative shower counts and positive time and flow.');
    loading(true);
    fail('');
    try {
      // Preserve the existing server access check before displaying local estimates.
      const {data} = await axios.post(buildUrl('water-budget'),{
        fresh_gal:Number(t.capacity[0]),gray_gal:Number(t.capacity[1]),black_gal:Number(t.capacity[2]),
        people:Number(t.people),showers_per_week:estimate.weekly,hot_days:false,subscription_id:accessToken
      },{timeout:12000});
      if (!data || data.is_premium_locked || data.days_remaining == null) fail('Water budget unavailable. Check your session.');
      else approve(t);
    } catch(e) {
      const why = classifyPremiumError(e,'Could not check water budget. Try again.');
      fail(why.kind === 'entitlement' ? 'Access unavailable. Sign in again.' : why.message);
    } finally {loading(false);}
  }
  return <Page title="Water Planning">
    <View style={s.card}>
      <Text style={s.heading}>Tanks</Text>
      <Text style={s.note}>Enter current fill for all tanks. Waste tanks use the space still available.</Text>
      {tanks.map((name,i)=><View style={{gap:8}} key={name}>
        {entry('capacity',i,name+' capacity (whole gallons)')}
        {entry('fill',i,name+' tank full (%)')}
      </View>)}
    </View>
    <View style={s.card}>
      <Field label="People" value={t.people} set={v=>{
        const n=Number(v);
        change({people:v,showers:Number.isInteger(n) && n>0 && n<=100 ?
          Array.from({length:n},(_,i)=>t.showers[i] ?? '2') : []});
      }}/>
      {t.showers.map((_,i)=>entry('showers',i,'Person '+(i+1)+' · showers per week'))}
      <Field label="Water running per shower (minutes)" value={t.minutes} set={minutes=>change({minutes})}/>
      <Field label="Shower flow (gal/min)" value={t.flow} set={flow=>change({flow})}/>
      <Text style={s.note}>Daily estimate per person includes 2 gal drinking and cooking, 2 gal to gray from sinks and 1 gal to black from flushing. Showers drain to gray. All draw from fresh.</Text>
      <Button label={busy?'Checking…':'Calculate'} disabled={busy} onPress={calculate}/>
      {!!error && <Text style={s.warning}>{error}</Text>}
    </View>
    {result && <View style={s.card}>
      <Text style={s.heading}>{Math.floor(result.limit)} full days · {tanks.filter((_,i)=>result.days[i]===result.limit).join(' and ')} limits your stay</Text>
      <Text style={s.note}>At the current average rate, until fresh runs out or waste fills up</Text>
      {tanks.map((name,i)=><View key={name}>
        <Text style={s.heading}>{name} · {result.days[i].toFixed(2)} days</Text>
        <Text style={s.body}>{result.daily[i].toFixed(2)} gal/day · {result.available[i].toFixed(1)} gal {i?'free space':'fresh water'} now · {result.left[i].toFixed(1)} gal left at first limit</Text>
      </View>)}
    </View>}
  </Page>;
}
