import React from 'react';
import { StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { Ionicons } from '@expo/vector-icons';

/** Stack the value under its label when horizontal space is tight: large text or a narrow window. */
export const STACK_FONT_SCALE = 1.2;
export const STACK_MAX_WIDTH = 360;

export function shouldStackRow(fontScale: number, windowWidth: number): boolean {
  return fontScale >= STACK_FONT_SCALE || windowWidth < STACK_MAX_WIDTH;
}

interface InfoRowProps {
  icon: React.ComponentProps<typeof Ionicons>['name'];
  label: string;
  /** Plain text value, or a node when the value needs its own layout (e.g. a status dot). */
  value: React.ReactNode;
  valueColor?: string;
  testID?: string;
  /** Test hook: override the measured font scale / width. */
  fontScale?: number;
  windowWidth?: number;
}

/**
 * A label/value row for card layouts. Side by side when there is room, stacked (label above,
 * value below, both wrapping) when the screen is narrow or the user's font size is large, so a
 * long value like the Features text can never run underneath its label.
 */
export function InfoRow({ icon, label, value, valueColor, testID, fontScale, windowWidth }: InfoRowProps) {
  const dims = useWindowDimensions();
  const stacked = shouldStackRow(fontScale ?? dims.fontScale ?? 1, windowWidth ?? dims.width);

  const valueNode =
    typeof value === 'string' || typeof value === 'number' ? (
      <Text style={[styles.value, stacked ? styles.valueStacked : styles.valueSide, valueColor ? { color: valueColor } : null]}>
        {value}
      </Text>
    ) : (
      value
    );

  return (
    <View style={[styles.row, stacked && styles.rowStacked]} data-testid={testID} testID={testID}>
      <View style={styles.left}>
        <Ionicons name={icon} size={22} color="#a1a1aa" />
        <Text style={styles.label}>{label}</Text>
      </View>
      {stacked ? <View style={styles.stackedValueWrap}>{valueNode}</View> : valueNode}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingVertical: 4, gap: 8 },
  rowStacked: { flexDirection: 'column', alignItems: 'flex-start', justifyContent: 'flex-start', gap: 4 },
  left: { flexDirection: 'row', alignItems: 'center', gap: 12, flexShrink: 0 },
  label: { color: '#a1a1aa', fontSize: 14, flexShrink: 1 },
  // Side by side: the value takes the remaining width and wraps, right-aligned, never under the label.
  valueSide: { flexShrink: 1, flexGrow: 1, minWidth: 0, textAlign: 'right', marginLeft: 12 },
  // Stacked: full width, left-aligned under the label text (icon 22 + gap 12).
  valueStacked: { alignSelf: 'stretch', textAlign: 'left' },
  stackedValueWrap: { alignSelf: 'stretch', paddingLeft: 34 },
  value: { color: '#ffffff', fontSize: 14, fontWeight: '500' },
});
