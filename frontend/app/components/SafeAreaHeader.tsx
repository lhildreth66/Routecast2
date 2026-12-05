import React from 'react';
import { StyleProp, View, ViewStyle } from 'react-native';
import { SafeAreaProvider, useSafeAreaInsets } from 'react-native-safe-area-context';
import { headerTopPadding } from '../utils/safeArea';

/**
 * A React Native <Modal> is its own window, so insets read outside it may not
 * match the window the header actually sits in (notably on Android edge-to-edge).
 * Wrap modal content in <ModalSafeArea> and use <InsetHeader> inside it.
 */
export function ModalSafeArea({ children }: { children: React.ReactNode }) {
  return <SafeAreaProvider style={{ flex: 1 }}>{children}</SafeAreaProvider>;
}

/** A header bar whose top padding clears the status bar / Dynamic Island. */
export function InsetHeader({
  style,
  iosGap,
  androidGap,
  children,
}: {
  style?: StyleProp<ViewStyle>;
  iosGap?: number;
  androidGap?: number;
  children: React.ReactNode;
}) {
  const insets = useSafeAreaInsets();
  return (
    <View style={[style, { paddingTop: headerTopPadding(insets.top, iosGap, androidGap) }]}>{children}</View>
  );
}
