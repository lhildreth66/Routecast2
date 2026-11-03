import React, { useEffect, useRef, useState } from 'react';
import { StyleSheet, Platform, View, Text } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { WebView } from 'react-native-webview';
import { generateRouteComparisonMapHtml } from '../utils/routeComparisonMapHtml';
import { RouteOption } from '../utils/routeComparison';

export { generateRouteComparisonMapHtml };


interface RouteComparisonMapProps {
  routes: RouteOption[];
  selectedIndex: number;
  /** Fired when the user taps a route line (or its marker) directly on the map, so the
   * matching card can be selected too — selection works in both directions. */
  onSelectRoute?: (index: number) => void;
}

export default function RouteComparisonMap({ routes, selectedIndex, onSelectRoute }: RouteComparisonMapProps) {
  const webViewRef = useRef<WebView>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const html = React.useMemo(() => generateRouteComparisonMapHtml(routes, selectedIndex), [routes]);

  useEffect(() => {
    webViewRef.current?.injectJavaScript(`window.__selectRoute && window.__selectRoute(${selectedIndex}); true;`);
  }, [selectedIndex]);

  // No geometry to show (e.g. an empty/filtered route list) — render a quiet placeholder
  // instead of an empty/broken WebView. Never touches routeData.
  if (routes.length === 0) {
    return (
      <View style={styles.fallback}>
        <Ionicons name="map-outline" size={28} color="#6b7280" />
        <Text style={styles.fallbackText}>No route geometry available to display.</Text>
      </View>
    );
  }

  if (loadFailed) {
    return (
      <View style={styles.fallback}>
        <Ionicons name="cloud-offline-outline" size={28} color="#6b7280" />
        <Text style={styles.fallbackText}>Map failed to load. Distance/time comparisons below are still available.</Text>
      </View>
    );
  }

  if (Platform.OS === 'web') {
    return <iframe srcDoc={html} style={{ flex: 1, border: 'none', width: '100%', height: '100%' } as any} />;
  }

  return (
    <WebView
      ref={webViewRef}
      source={{ html }}
      style={styles.webview}
      javaScriptEnabled
      domStorageEnabled
      scalesPageToFit
      onError={() => setLoadFailed(true)}
      onHttpError={() => setLoadFailed(true)}
      onMessage={(event) => {
        try {
          const data = JSON.parse(event.nativeEvent.data);
          if (data?.type === 'selectRoute' && typeof data.index === 'number') {
            onSelectRoute?.(data.index);
          }
        } catch {
          // Ignore malformed/unexpected messages — never crash the screen over a tap.
        }
      }}
    />
  );
}

const styles = StyleSheet.create({
  webview: { flex: 1 },
  fallback: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    padding: 24,
    backgroundColor: '#18181b',
  },
  fallbackText: {
    color: '#a1a1aa',
    fontSize: 13,
    textAlign: 'center',
  },
});

