import React from 'react';
import { View, ScrollView, StyleSheet, Text, TextInput, TouchableOpacity } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router } from 'expo-router';

export const s = StyleSheet.create({
  page:{flex:1,backgroundColor:'#090e19'}, content:{padding:18,gap:16,paddingBottom:36},
  card:{padding:16,backgroundColor:'#152033',borderRadius:14,gap:10},
  title:{fontWeight:'700',fontSize:24,color:'white'}, heading:{fontWeight:'600',fontSize:17,color:'#ddedff'},
  body:{fontSize:15,color:'#ccd6e6',lineHeight:22}, note:{fontSize:14,color:'#a9bed5',lineHeight:20},
  input:{backgroundColor:'#0b1321',borderColor:'#42516a',borderWidth:1,borderRadius:9,color:'white',padding:12,fontSize:16},
  button:{backgroundColor:'#155e75',padding:13,borderRadius:9,alignItems:'center'},
  link:{fontSize:16,color:'#67e8f9',fontWeight:'600'}, row:{flexDirection:'row',gap:10,flexWrap:'wrap',alignItems:'center'},
  warning:{color:'#fcd58d',lineHeight:21,fontSize:15},
});

export function Page({title,children}:React.PropsWithChildren<{title:string}>) {
  return <SafeAreaView style={s.page}>
    <ScrollView contentContainerStyle={s.content} keyboardShouldPersistTaps="handled">
      <TouchableOpacity onPress={() => router.canGoBack() ? router.back() : router.replace('/')} hitSlop={8}>
        <Text style={s.link}>← Back</Text>
      </TouchableOpacity>
      <Text style={s.title}>{title}</Text>
      {children}
    </ScrollView>
  </SafeAreaView>;
}

export function Button({label,onPress,disabled=false}:{label:string;onPress:()=>void;disabled?:boolean}) {
  return <TouchableOpacity accessibilityRole="button" disabled={disabled} style={[s.button, disabled && {opacity:0.6}]} onPress={onPress}>
    <Text style={s.heading}>{label}</Text>
  </TouchableOpacity>;
}

export function Field({label,value,set,placeholder}:{label:string;value:string;set:(v:string)=>void;placeholder?:string}) {
  return <View style={{gap:5}}>
    <Text style={s.body}>{label}</Text>
    <TextInput accessibilityLabel={label} style={s.input} value={value} keyboardType="decimal-pad"
      onChangeText={set} placeholder={placeholder} placeholderTextColor="#93a7bf"/>
  </View>;
}
