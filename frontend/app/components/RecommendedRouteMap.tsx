import React, { useState } from 'react';
import { StyleSheet, Platform, View, Text } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { WebView } from 'react-native-webview';
import { generateRecommendedRouteMapHtml } from '../utils/routeComparisonMapHtml';
import { RouteOption } from '../utils/routeComparison';

interface RecommendedRouteMapProps {
  route: RouteOption;
}

/** "View Recommended Route Map" — shows exactly ONE route (no numbered pills, no other
 * colored lines, no tap-to-select controls), the start/end points, and relevant weather-warning
 * areas. Mirrors RouteComparisonMap's WebView-wrapping/fallback pattern; intentionally has no
 * onSelectRoute prop at all, since there is nothing else here to select. */
export default function RecommendedRouteMap({ route }: RecommendedRouteMapProps) {
  const [loadFailed, setLoadFailed] = useState(false);
  const html = React.useMemo(() => generateRecommendedRouteMapHtml(route), [route]);

  if (!route?.routeGeometry) {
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
        <Text style={styles.fallbackText}>Map failed to load. Distance/time details are still available.</Text>
      </View>
    );
  }

  if (Platform.OS === 'web') {
    return <iframe srcDoc={html} style={{ flex: 1, border: 'none', width: '100%', height: '100%' } as any} />;
  }

  return (
    <WebView
      source={{ html }}
      style={styles.webview}
      javaScriptEnabled
      domStorageEnabled
      scalesPageToFit
      onError={() => setLoadFailed(true)}
      onHttpError={() => setLoadFailed(true)}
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
