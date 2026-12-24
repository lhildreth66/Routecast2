import React from 'react';
import { Platform, Text, TextStyle, StyleProp } from 'react-native';

/**
 * Home quick-access label that must stay whole on one line ("Boondockers").
 * On Android a single long word that does not fit is split mid-word, so the label
 * stays on one line and shrinks only as much as the button width requires.
 * Other platforms keep the previous one-line behavior.
 */
export default function QuickAccessLabel({ style, children }: { style: StyleProp<TextStyle>; children: string }) {
  return Platform.OS === 'android'
    ? <Text style={style} numberOfLines={1} adjustsFontSizeToFit textBreakStrategy="simple">{children}</Text>
    : <Text style={style} numberOfLines={1}>{children}</Text>;
}
