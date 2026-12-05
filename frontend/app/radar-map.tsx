import React, { useState, useEffect } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  ActivityIndicator,
  Platform,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { headerTopPadding, MIN_TOUCH_TARGET, TOUCH_SLOP } from './utils/safeArea';
import { WebView } from 'react-native-webview';
import { router } from 'expo-router';

const goHome = () => router.replace('/');
import { Ionicons } from '@expo/vector-icons';
import axios from 'axios';
import * as Location from 'expo-location';
import { API_BASE, buildUrl } from '../lib/apiConfig';

interface AlertFeature {
  id: string;
  event: string;
  headline: string;
  description: string;
  severity: string;
  urgency: string;
  areas: string[];
  effective: string | null;
  expires: string | null;
  color: string;
  category: string;
  priority: number;
  geometry: any | null;
}

export default function RadarMapScreen() {
  const insets = useSafeAreaInsets();
  const [loading, setLoading] = useState(true);
  const [alerts, setAlerts] = useState<AlertFeature[]>([]);
  const [userLocation, setUserLocation] = useState<{ lat: number; lon: number } | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    loadData();
  }, []);

  const loadData = async () => {
    setLoading(true);
    setError('');
    console.log('[RadarMap] Loading data...');
    console.log('[RadarMap] API_BASE:', API_BASE);

    try {
      // Get user location
      console.log('[RadarMap] Requesting location permission...');
      const { status } = await Location.requestForegroundPermissionsAsync();
      console.log('[RadarMap] Location permission status:', status);
      
      if (status === 'granted') {
        console.log('[RadarMap] Getting current position...');
        const location = await Location.getCurrentPositionAsync({});
        setUserLocation({
          lat: location.coords.latitude,
          lon: location.coords.longitude,
        });
        console.log('[RadarMap] User location:', location.coords.latitude, location.coords.longitude);
      } else {
        console.warn('[RadarMap] Location permission denied');
      }

        // Fetch alerts from backend if available
      if (API_BASE) {
        try {
          console.log('[RadarMap] Fetching alerts from:', buildUrl('radar/alerts/map'));
          const response = await axios.get(buildUrl('radar/alerts/map'), { timeout: 10000 });
          console.log('[RadarMap] Alerts response:', response.status, response.data?.alerts?.length || 0, 'alerts');
          setAlerts(response.data.alerts || []);
        } catch (alertErr: any) {
          console.warn('[RadarMap] Failed to load weather alerts:', alertErr.message || alertErr);
          console.warn('[RadarMap] Continuing without alerts - map will still work');
          // Continue without alerts - map will still work
        }
      } else {
        console.warn('[RadarMap] Backend URL not configured, radar map will work without weather alerts');
      }
    } catch (err: any) {
      console.error('[RadarMap] Error loading radar data:', err.message || err);
      setError('Failed to load location data');
    } finally {
      setLoading(false);
      console.log('[RadarMap] Data loading complete');
    }
  };

  // Generate self-contained Leaflet map HTML with alerts and radar
  const generateMapHTML = () => {
    const alertsJSON = JSON.stringify(alerts);
    const userLoc = userLocation ? JSON.stringify(userLocation) : 'null';

    // Android-only: CARTO's anonymous basemap tiles have been showing an
    // "API KEY REQUIRED" watermark on Android. Use Esri's no-key dark basemap
    // for Android only; iOS/web keep the original CARTO URL unchanged.
    const baseTileUrl = Platform.OS === 'android'
      ? 'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}'
      : 'https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png';
    const baseTileAttribution = Platform.OS === 'android'
      ? '&copy; Esri &mdash; Source: Esri, HERE, Garmin'
      : '&copy; OpenStreetMap, &copy; CARTO';
    const baseTileSubdomains = Platform.OS === 'android' ? '' : 'abcd';

    return `
<!DOCTYPE html>
<html>
<head>
  <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no">
  <link rel="stylesheet" href="https://unpkg.com/leaflet@1.9.4/dist/leaflet.css" />
  <script src="https://unpkg.com/leaflet@1.9.4/dist/leaflet.js"></script>
  <style>
    * { margin: 0; padding: 0; box-sizing: border-box; }
    html, body { height: 100%; width: 100%; overflow: hidden; }
    #map { height: 100%; width: 100%; background: #1a1a1a; }
    .leaflet-container { background: #1a1a1a; }
    .legend {
      position: absolute;
      bottom: 10px;
      left: 10px;
      background: rgba(26, 26, 26, 0.95);
      color: #fff;
      padding: 10px;
      border-radius: 8px;
      box-shadow: 0 2px 8px rgba(0,0,0,0.4);
      z-index: 1000;
      font-family: -apple-system, BlinkMacSystemFont, sans-serif;
      font-size: 11px;
    }
    .legend-title {
      font-weight: bold;
      margin-bottom: 6px;
      font-size: 12px;
      color: #eab308;
    }
    .legend-item {
      display: flex;
      align-items: center;
      margin: 4px 0;
    }
    .legend-color {
      width: 16px;
      height: 12px;
      margin-right: 6px;
      border-radius: 3px;
      border: 1px solid rgba(255,255,255,0.3);
    }
    .alert-popup {
      min-width: 200px;
      max-width: 280px;
      background: #27272a;
      color: #fff;
      border-radius: 8px;
      padding: 12px;
    }
    .alert-popup h3 {
      margin: 0 0 8px 0;
      font-size: 14px;
      color: #eab308;
    }
    .alert-popup p {
      margin: 4px 0;
      font-size: 12px;
      color: #d4d4d8;
    }
    .radar-toggle {
      position: absolute;
      top: 10px;
      right: 10px;
      background: rgba(26, 26, 26, 0.95);
      color: #eab308;
      padding: 8px 14px;
      border-radius: 6px;
      font-size: 12px;
      font-weight: 600;
      cursor: pointer;
      z-index: 1000;
      box-shadow: 0 2px 6px rgba(0,0,0,0.4);
      border: 1px solid #eab308;
    }
    .radar-toggle.active {
      background: #eab308;
      color: #1a1a1a;
    }
  </style>
</head>
<body>
  <div id="map"></div>
  <div class="radar-toggle" onclick="toggleRadar()" id="radarBtn">🌧️ Radar</div>
  <div class="legend">
    <div class="legend-title">Weather Alerts</div>
    <div class="legend-item">
      <div class="legend-color" style="background: #FF69B4;"></div>
      <span>Snow/Winter</span>
    </div>
    <div class="legend-item">
      <div class="legend-color" style="background: #0000FF;"></div>
      <span>Ice/Cold</span>
    </div>
    <div class="legend-item">
      <div class="legend-color" style="background: #228B22;"></div>
      <span>Rain/Flood</span>
    </div>
    <div class="legend-item">
      <div class="legend-color" style="background: #FFA500;"></div>
      <span>Thunderstorm</span>
    </div>
    <div class="legend-item">
      <div class="legend-color" style="background: #FF0000;"></div>
      <span>Tornado</span>
    </div>
    <div class="legend-item">
      <div class="legend-color" style="background: #DC143C;"></div>
      <span>Hurricane</span>
    </div>
  </div>
  
  <script>
    try {
      // Send console messages to React Native
      const originalLog = console.log;
      const originalError = console.error;
      const originalWarn = console.warn;
      
      console.log = function(...args) {
        window.ReactNativeWebView?.postMessage(JSON.stringify({ type: 'log', message: args.join(' ') }));
        originalLog.apply(console, args);
      };
      console.error = function(...args) {
        window.ReactNativeWebView?.postMessage(JSON.stringify({ type: 'error', message: args.join(' ') }));
        originalError.apply(console, args);
      };
      console.warn = function(...args) {
        window.ReactNativeWebView?.postMessage(JSON.stringify({ type: 'warn', message: args.join(' ') }));
        originalWarn.apply(console, args);
      };
      
      console.log('WebView script started');
      console.log('API_BASE:', '${API_BASE}');
      
      const alerts = ${alertsJSON};
      const userLocation = ${userLoc};
      
      console.log('Alerts loaded:', alerts.length);
      console.log('User location:', userLocation);
      
      // Initialize map
      const map = L.map('map', {
        zoomControl: true,
        attributionControl: true,
      }).setView(userLocation ? [userLocation.lat, userLocation.lon] : [39.8283, -98.5795], userLocation ? 8 : 4);
      
      console.log('Map initialized');
      
      // Add dark base layer
      L.tileLayer('${baseTileUrl}', {
        attribution: '${baseTileAttribution}',
        subdomains: '${baseTileSubdomains}',
        maxZoom: 20
      }).addTo(map);
      
      console.log('Base layer added');
    
    // Add user location marker
    if (userLocation) {
      L.circleMarker([userLocation.lat, userLocation.lon], {
        radius: 8,
        color: '#eab308',
        fillColor: '#eab308',
        fillOpacity: 0.8,
        weight: 2
      }).addTo(map).bindPopup('<b style="color:#eab308">Your Location</b>');
    }
    
    // Add alert polygons
    alerts.forEach(alert => {
      if (alert.geometry && alert.geometry.coordinates) {
        const style = {
          color: alert.color,
          weight: 2,
          opacity: 0.8,
          fillColor: alert.color,
          fillOpacity: 0.3
        };
        
        try {
          const layer = L.geoJSON(alert.geometry, { style }).addTo(map);
          
          const popupContent = 
            '<div class="alert-popup">' +
              '<h3>' + alert.event + '</h3>' +
              '<p><strong>Severity:</strong> ' + alert.severity + '</p>' +
              '<p><strong>Areas:</strong> ' + alert.areas.slice(0, 3).join(', ') + '</p>' +
              '<p><strong>Expires:</strong> ' + (alert.expires ? new Date(alert.expires).toLocaleString() : 'Unknown') + '</p>' +
            '</div>';
          
          layer.bindPopup(popupContent);
        } catch (e) {
          console.error('Failed to add alert layer:', e);
        }
      }
    });
    
    // Radar layer
    let radarLayer = null;
    let radarVisible = false;
    
    async function toggleRadar() {
      const btn = document.getElementById('radarBtn');
      
      if (radarVisible) {
        // Hide radar
        if (radarLayer) {
          map.removeLayer(radarLayer);
          radarLayer = null;
        }
        radarVisible = false;
        btn.classList.remove('active');
        btn.textContent = '🌧️ Radar';
      } else {
        // Show radar
        btn.textContent = 'Loading...';
        try {
          // Try backend first if available
          const apiBase = API_BASE;
          let tileUrl = null;
          
          if (apiBase) {
            try {
              const response = await fetch(buildUrl('radar/tiles'));
              const data = await response.json();
              tileUrl = data.tile_url;
              if (tileUrl) {
                console.log('[map] RainViewer layer added (backend tile)', { timestamp: data.timestamp });
              }
            } catch (backendErr) {
              console.warn('Backend radar unavailable, falling back to direct RainViewer');
            }
          }
          
          // Fallback to RainViewer directly if backend unavailable
          if (!tileUrl) {
            const rainResponse = await fetch('https://api.rainviewer.com/public/weather-maps.json');
            const rainData = await rainResponse.json();
            if (rainData.radar && rainData.radar.past && rainData.radar.past.length > 0) {
              const latest = rainData.radar.past[rainData.radar.past.length - 1];
              tileUrl = 'https://tilecache.rainviewer.com' + latest.path + '/512/{z}/{x}/{y}/2/1_1.png';
              console.log('[map] RainViewer layer added (direct)', { timestamp: latest.time, path: latest.path });
            }
          }
          
          if (tileUrl) {
            radarLayer = L.tileLayer(tileUrl, {
              opacity: 0.7,
              attribution: 'RainViewer'
            }).addTo(map);
            radarVisible = true;
            btn.classList.add('active');
            btn.textContent = '🌧️ Radar ON';
          } else {
            btn.textContent = '🌧️ Radar (N/A)';
          }
        } catch (e) {
          console.error('Failed to load radar:', e);
          btn.textContent = '🌧️ Radar (Error)';
        }
      }
    }
    } catch (err) {
      console.error('WebView script error:', err.message, err.stack);
      window.ReactNativeWebView?.postMessage(JSON.stringify({ type: 'error', message: 'Script error: ' + err.message }));
    }
  </script>
</body>
</html>
    `;
  };

  if (loading) {
    return (
      <View style={styles.loadingContainer}>
        <View style={[styles.header, { paddingTop: headerTopPadding(insets.top, 24) }]}>
          <TouchableOpacity onPress={goHome} style={styles.headerBtn} hitSlop={TOUCH_SLOP} accessibilityRole="button" accessibilityLabel="Back">
            <Ionicons name="chevron-back" size={24} color="#e4e4e7" />
          </TouchableOpacity>
          <Text style={styles.headerTitle}>Weather Radar</Text>
          <View style={{ width: MIN_TOUCH_TARGET }} />
        </View>
        <View style={styles.loadingContent}>
          <ActivityIndicator size="large" color="#eab308" />
          <Text style={styles.loadingText}>Loading radar data...</Text>
        </View>
      </View>
    );
  }

  if (error) {
    return (
      <View style={styles.container}>
        <View style={[styles.header, { paddingTop: headerTopPadding(insets.top, 24) }]}>
          <TouchableOpacity onPress={goHome} style={styles.headerBtn} hitSlop={TOUCH_SLOP} accessibilityRole="button" accessibilityLabel="Back">
            <Ionicons name="chevron-back" size={24} color="#e4e4e7" />
          </TouchableOpacity>
          <Text style={styles.headerTitle}>Weather Radar</Text>
          <View style={{ width: MIN_TOUCH_TARGET }} />
        </View>
        <View style={styles.errorContainer}>
          <Ionicons name="alert-circle" size={48} color="#ef4444" />
          <Text style={styles.errorText}>{error}</Text>
          <TouchableOpacity style={styles.retryButton} onPress={loadData}>
            <Text style={styles.retryButtonText}>Retry</Text>
          </TouchableOpacity>
        </View>
      </View>
    );
  }

  return (
    <View style={styles.container}>
      <View style={[styles.header, { paddingTop: headerTopPadding(insets.top, 24) }]}>
        <TouchableOpacity onPress={goHome} style={styles.headerBtn} hitSlop={TOUCH_SLOP} accessibilityRole="button" accessibilityLabel="Back">
          <Ionicons name="chevron-back" size={24} color="#e4e4e7" />
        </TouchableOpacity>
        <Text style={styles.headerTitle}>Weather Radar & Alerts</Text>
        <TouchableOpacity onPress={loadData} style={styles.headerBtn} hitSlop={TOUCH_SLOP} accessibilityRole="button" accessibilityLabel="Refresh radar">
          <Ionicons name="refresh" size={22} color="#eab308" />
        </TouchableOpacity>
      </View>

      {/* Platform-specific rendering: iframe for web, WebView for native */}
      {Platform.OS === 'web' ? (
        <iframe
          srcDoc={generateMapHTML()}
          style={{
            width: '100%',
            flex: 1,
            border: 'none',
          }}
          title="Weather Radar Map"
        />
      ) : (
        <WebView
          source={{ html: generateMapHTML() }}
          style={styles.webview}
          javaScriptEnabled={true}
          domStorageEnabled={true}
          startInLoadingState={true}
          scalesPageToFit={true}
          originWhitelist={['*']}
          allowFileAccessFromFileURLs={true}
          allowUniversalAccessFromFileURLs={true}
          mixedContentMode="always"
          onError={(syntheticEvent) => {
            const { nativeEvent } = syntheticEvent;
            console.error('[RadarMap] WebView error:', JSON.stringify(nativeEvent, null, 2));
            setError(`WebView error: ${nativeEvent.description || 'Unknown error'}`);
          }}
          onMessage={(event) => {
            try {
              const msg = JSON.parse(event.nativeEvent.data);
              const prefix = `[WebView ${msg.type}]`;
              if (msg.type === 'error') {
                console.error(prefix, msg.message);
              } else if (msg.type === 'warn') {
                console.warn(prefix, msg.message);
              } else {
                console.log(prefix, msg.message);
              }
            } catch (e) {
              console.log('[WebView]', event.nativeEvent.data);
            }
          }}
          onLoadEnd={() => {
            console.log('[RadarMap] WebView loaded successfully');
          }}
          onLoadStart={() => {
            console.log('[RadarMap] WebView loading started...');
          }}
          onHttpError={(syntheticEvent) => {
            const { nativeEvent } = syntheticEvent;
            console.error('[RadarMap] HTTP error:', nativeEvent.statusCode, nativeEvent.url);
          }}
          renderError={(errorName) => (
            <View style={styles.errorContainer}>
              <Ionicons name="alert-circle" size={48} color="#ef4444" />
              <Text style={styles.errorText}>Map Error: {errorName}</Text>
              <TouchableOpacity onPress={loadData} style={styles.retryButton}>
                <Text style={styles.retryButtonText}>Retry</Text>
              </TouchableOpacity>
            </View>
          )}
        />
      )}

      <View style={[styles.footer, { paddingBottom: insets.bottom + 8 }]}>
        <Text style={styles.footerText}>
          🌧️ Radar {alerts.length > 0 ? `& ${alerts.length} active alert${alerts.length !== 1 ? 's' : ''}` : '(alerts unavailable)'} • {API_BASE ? 'Live NWS data' : 'Limited mode - backend not connected'}
        </Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#18181b',
  },
  loadingContainer: {
    flex: 1,
    backgroundColor: '#18181b',
  },
  loadingContent: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderBottomColor: '#27272a',
    backgroundColor: '#18181b',
  },
  headerBtn: {
    minWidth: MIN_TOUCH_TARGET,
    minHeight: MIN_TOUCH_TARGET,
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerTitle: {
    fontSize: 18,
    fontWeight: '700',
    color: '#ffffff',
  },
  webview: {
    flex: 1,
  },
  footer: {
    paddingHorizontal: 16,
    paddingVertical: 8,
    backgroundColor: '#27272a',
    borderTopWidth: 1,
    borderTopColor: '#3f3f46',
  },
  footerText: {
    color: '#9ca3af',
    fontSize: 12,
    textAlign: 'center',
  },
  loadingText: {
    color: '#9ca3af',
    fontSize: 14,
    marginTop: 12,
  },
  errorContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    padding: 24,
  },
  errorText: {
    color: '#ef4444',
    fontSize: 16,
    textAlign: 'center',
    marginTop: 16,
    marginBottom: 24,
  },
  retryButton: {
    backgroundColor: '#eab308',
    paddingHorizontal: 24,
    paddingVertical: 12,
    borderRadius: 8,
  },
  retryButtonText: {
    color: '#1a1a1a',
    fontSize: 16,
    fontWeight: '600',
  },
});
