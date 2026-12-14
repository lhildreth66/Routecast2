import React, { useState } from 'react';
import { Alert, Linking, Text, TouchableOpacity, View } from 'react-native';
import { checksFor, Directory } from './sources';
import { s } from './ui';

const prompts = {
  weigh: 'Compare station names, roads and travel direction. Directories do not confirm live status or grant a bypass.',
  parking: 'Check the exact location, date and space type. Reserved and general parking may have different rules.',
  service: 'Match the street address and call ahead to confirm vehicle size and services.',
};

export default function DirectoryLinks({ kind }: {kind: Directory}) {
  const [open, setOpen] = useState(false);
  return <View style={{marginTop:12, gap:8}}>
    <TouchableOpacity accessibilityRole="button" accessibilityState={{expanded:open}}
      onPress={()=>setOpen(!open)} style={{paddingVertical:8}}>
      <Text style={s.link}>{open ? 'Hide directories' : 'Check official directories'}</Text>
    </TouchableOpacity>
    {open && <>
      <Text style={s.note}>{prompts[kind]}</Text>
      {checksFor(kind).map(({label,url})=>
        <TouchableOpacity key={url} accessibilityRole="link" style={{paddingVertical:10}}
          onPress={()=>Linking.openURL(url).catch(()=>Alert.alert('Could not open directory',url))}>
          <Text style={s.link}>{label} ↗</Text>
        </TouchableOpacity>)}
    </>}
  </View>;
}
