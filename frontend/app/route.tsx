import React, { useState, useEffect, useMemo, useRef } from 'react';
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  LayoutChangeEvent,
  TouchableOpacity,
  ActivityIndicator,
  Platform,
  Share,
  Linking,
  Modal,
  TextInput,
  Dimensions,
  Alert,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useLocalSearchParams, router } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import * as Speech from 'expo-speech';
import { format, parseISO } from 'date-fns';
import axios from 'axios';
import { buildUrl } from '../lib/apiConfig';
import { WebView } from 'react-native-webview';
import { resolveRoutePointCondition } from './utils/routeCondition';
import { getActionBarBottomPadding } from './utils/layoutInsets';
import { bridgePanel, navigationClearanceWarning, routeClearanceBanner, TripVehicle, classifyBridges, SEVERITY_TEXT, tallNavigation, tripVehicle } from './utils/bridgeClearance';
import { dedupeAlerts } from './utils/weatherAlerts';
import { formatDistanceMiles } from './utils/distanceFormat';
import {
  buildRouteOptions,
  buildNavigationWaypoints,
  buildGoogleMapsDirectionsUrl,
  buildNativeNavigationIntent,
  getMapsAvoidParam,
  isCurrentLocationOrigin,
  getRecommendedOption,
  getNavigationButtonLabel,
  decodePolyline,
  RouteOption,
  RouteGeometryOption,
  WeatherRerouteAssessment,
} from './utils/routeComparison';
import RecommendedRouteMap from './components/RecommendedRouteMap';
import RecommendedRouteSection from './components/RecommendedRouteSection';

const API_BASE = process.env.EXPO_PUBLIC_BACKEND_URL || '';
const routeApiUrl = (path: string) => Platform.OS === 'android' ? buildUrl(path) : `${API_BASE}/api/${path}`;
const { width: SCREEN_WIDTH } = Dimensions.get('window');

// Types
interface RoadCondition {
  condition: string;
  severity: number;
  label: string;
  icon: string;
  color: string;
  description: string;
  recommendation: string;
}

interface TurnByTurnStep {
  instruction: string;
  distance_miles: number;
  duration_minutes: number;
  road_name: string;
  maneuver: string;
  road_condition: RoadCondition | null;
  weather_at_step: string | null;
  temperature: number | null;
  has_alert: boolean;
}

interface WeatherData {
  temperature: number | null;
  conditions: string | null;
  wind_speed: string | null;
  humidity: number | null;
}

interface WeatherAlert {
  event: string;
  headline: string;
  severity: string;
}

interface WaypointWeather {
  waypoint: {
    lat: number;
    lon: number;
    name: string;
    distance_from_start: number | null;
    eta_minutes: number | null;
    arrival_time: string | null;
  };
  weather: WeatherData | null;
  alerts: WeatherAlert[];
}

interface SafetyScore {
  overall_score: number;
  risk_level: string;
  vehicle_type: string;
  factors: string[];
  recommendations: string[];
}

interface HazardAlert {
  type: string;
  severity: string;
  distance_miles: number;
  eta_minutes: number;
  message: string;
  recommendation: string;
  countdown_text: string;
  id?: string;
  alert_id?: string;
  event?: string;
  headline?: string;
  full_description?: string;
  description?: string;
  instruction?: string;
  areaDesc?: string;
  onset?: string;
  expires?: string;
  location_name?: string;
  driver_action?: string;
  properties?: {
    event?: string;
    headline?: string;
    description?: string;
    instruction?: string;
    areaDesc?: string;
    onset?: string;
    expires?: string;
  };
  source?: string;
  alert_level?: string;
}

interface BridgeClearanceAlert {
  bridge_name: string;
  clearance_ft: number;
  vehicle_height_ft: number;
  distance_miles: number;
  latitude: number;
  longitude: number;
  warning: string;
  margin_ft?: number; // clearance minus vehicle height, from the backend
  warning_level?: string; // 'danger' | 'caution' | 'safe', from the backend
}

interface RouteData {
  id: string;
  origin: string;
  destination: string;
  total_duration_minutes: number | null;
  total_distance_miles: number | null;
  waypoints: WaypointWeather[];
  safety_score: SafetyScore | null;
  hazard_alerts: HazardAlert[];
  bridge_clearance_alerts?: BridgeClearanceAlert[];
  // True only when the backend's Overpass bridge-clearance lookup genuinely completed (even if
  // it found zero bridges) -- false/absent means the check could not be performed at all, and
  // bridge_clearance_alerts being empty must never be shown as a confirmed-clear result.
  bridge_check_succeeded?: boolean;
  // True whenever a bridge-clearance check was actually requested for this trip (Trucker Mode
  // or an explicit bridge-alerts flag) -- lets the UI distinguish "never asked" from "asked but
  // the check failed", without guessing from unrelated fields like trucker_warnings.
  bridge_alerts_enabled?: boolean;
  turn_by_turn: TurnByTurnStep[];
  road_condition_summary: string | null;
  worst_road_condition: string | null;
  reroute_recommended: boolean;
  reroute_reason: string | null;
  trucker_warnings: string[];
  ai_summary: string | null;
  // Smart Weather Rerouting Phase 0/1 (Android Compare Routes feature) — additive/optional.
  route_geometry?: string;
  // Set by the server when the route was planned around the vehicle's height.
  routing_provider?: string; // 'here' | 'mapbox'
  clearance_status?: string; // 'not_checked' | 'unverified' | 'no_known_restriction' | 'restriction_detected'
  client_vehicle?: TripVehicle; // Android: vehicle details sent with this trip (set by the home screen)
  route_alternatives?: RouteGeometryOption[];
  weather_reroute?: WeatherRerouteAssessment | null;
  // Required user-entered stops, in trip order — must never be dropped/replaced by the
  // auto-generated shaping waypoints used to bias alternate-route navigation handoff.
  stops?: { location: string; type?: string }[];
}

const formatDuration = (minutes: number): string => {
  const hours = Math.floor(minutes / 60);
  const mins = minutes % 60;
  if (hours === 0) return `${mins} min`;
  return mins > 0 ? `${hours}h ${mins}m` : `${hours}h`;
};

const getManeuverIcon = (maneuver: string): string => {
  const icons: { [key: string]: string } = {
    'turn-right': 'arrow-forward',
    'turn-left': 'arrow-back',
    'merge': 'git-merge-outline',
    'straight': 'arrow-up',
    'depart': 'navigate',
    'arrive': 'flag',
    'roundabout': 'reload',
    'exit': 'exit-outline',
    'fork': 'git-branch-outline',
  };
  return icons[maneuver] || 'arrow-forward';
};

// Generate radar map HTML using IEM WMS layer for NWS Watch/Warning/Advisory colored zones
const generateRadarMapHtml = (centerLat: number, centerLon: number): string => {
  const usLat = Math.max(25, Math.min(48, centerLat));
  const usLon = Math.max(-124, Math.min(-68, centerLon));

  // Android-only: CARTO's anonymous basemap tiles have been showing an
  // "API KEY REQUIRED" watermark on Android. Use Esri's no-key light basemap
  // for Android only; iOS/web keep the original CARTO URL unchanged.
  const baseTileUrl = Platform.OS === 'android'
    ? 'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}'
    : 'https://{s}.basemaps.cartocdn.com/light_all/{z}/{x}/{y}{r}.png';

  // Android-only: the Esri Base layer alone has very faint state borders and
  // no city/highway labels. Esri's companion "Reference" layer is designed to
  // sit above thematic content (our radar) and adds boundaries + labels back in.
  const referenceTileUrl = Platform.OS === 'android'
    ? 'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Reference/MapServer/tile/{z}/{y}/{x}'
    : '';

  // Android-only: RainViewer's radar backend has no real tile data past
  // native zoom 7 (map zoom 8, given zoomOffset -1) — requesting further
  // returns a "Zoom Level Not Supported" placeholder. maxNativeZoom tells
  // Leaflet to stop fetching past that point and upscale the last valid,
  // correctly-georeferenced tile instead (no shift in storm location).
  const radarMaxNativeZoom = Platform.OS === 'android' ? 8 : undefined;

  return `
    <!DOCTYPE html>
    <html>
    <head>
      <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no">
      <link rel="stylesheet" href="https://unpkg.com/leaflet@1.9.4/dist/leaflet.css" />
      <script src="https://unpkg.com/leaflet@1.9.4/dist/leaflet.js"></script>
      <style>
        * { margin: 0; padding: 0; box-sizing: border-box; }
        html, body { width: 100%; height: 100%; background: #f0f0f0; }
        #map { width: 100%; height: calc(100% - 120px); }
        .legend-box {
          position: fixed;
          bottom: 0;
          left: 0;
          right: 0;
          background: #003366;
          padding: 8px 12px;
          z-index: 1000;
          font-family: -apple-system, BlinkMacSystemFont, sans-serif;
        }
        .legend-title {
          color: #fff;
          font-size: 13px;
          font-weight: 700;
          margin-bottom: 6px;
          text-align: center;
        }
        .legend-grid {
          display: grid;
          grid-template-columns: repeat(3, 1fr);
          gap: 4px;
        }
        .legend-item {
          display: flex;
          align-items: center;
          gap: 6px;
        }
        .legend-color {
          width: 18px;
          height: 12px;
          border-radius: 2px;
          border: 1px solid rgba(255,255,255,0.3);
        }
        .legend-text {
          color: #fff;
          font-size: 10px;
          font-weight: 500;
        }
        .controls-row {
          position: absolute;
          bottom: 125px;
          left: 10px;
          z-index: 1000;
        }
        .toggle-btn {
          background: rgba(0,51,102,0.9);
          border: 1px solid #4fc3f7;
          color: #4fc3f7;
          padding: 2px 6px;
          border-radius: 8px;
          font-size: 8px;
          font-weight: 600;
          cursor: pointer;
        }
        .toggle-btn.active { background: #4fc3f7; color: #003366; }
        .time-display {
          color: #fff;
          font-size: 11px;
          font-weight: 500;
        }
        .zoom-controls {
          position: absolute;
          top: 10px;
          right: 10px;
          background: #fff;
          border-radius: 8px;
          box-shadow: 0 2px 8px rgba(0,0,0,0.25);
          z-index: 1000;
          overflow: hidden;
        }
        .zoom-btn {
          display: flex;
          align-items: center;
          justify-content: center;
          width: 44px;
          height: 44px;
          background: #fff;
          border: none;
          font-size: 24px;
          font-weight: bold;
          cursor: pointer;
          color: #003366;
        }
        .zoom-btn:first-child { border-bottom: 1px solid #ddd; }
        .zoom-btn:active { background: #e0e0e0; }
        .leaflet-control-zoom { display: none !important; }
        #alertOverlay {
          position: absolute;
          top: 0;
          left: 0;
          right: 0;
          bottom: 120px;
          pointer-events: none;
          z-index: 500;
        }
      </style>
    </head>
    <body>
      <div id="map"></div>
      <img id="alertOverlay" src="" style="display:none;" />
      <div class="zoom-controls">
        <button class="zoom-btn" id="zoomInBtn">+</button>
        <button class="zoom-btn" id="zoomOutBtn">−</button>
      </div>
      <div class="controls-row">
        <button class="toggle-btn active" id="radarBtn">☁️ Radar</button>
      </div>
      <div class="legend-box">
        <div class="legend-title">⚠️ NWS WATCH / WARNING / ADVISORY</div>
        <div class="legend-grid">
          <div class="legend-item">
            <div class="legend-color" style="background: #ff69b4;"></div>
            <span class="legend-text">Winter Storm</span>
          </div>
          <div class="legend-item">
            <div class="legend-color" style="background: #9400d3;"></div>
            <span class="legend-text">Special Statement</span>
          </div>
          <div class="legend-item">
            <div class="legend-color" style="background: #00ffff;"></div>
            <span class="legend-text">Extreme Cold</span>
          </div>
          <div class="legend-item">
            <div class="legend-color" style="background: #00ff00;"></div>
            <span class="legend-text">Flood</span>
          </div>
          <div class="legend-item">
            <div class="legend-color" style="background: #ff0000;"></div>
            <span class="legend-text">Tornado</span>
          </div>
          <div class="legend-item">
            <div class="legend-color" style="background: #ffa500;"></div>
            <span class="legend-text">Severe T-Storm</span>
          </div>
        </div>
      </div>
      <script>
        var map = L.map('map', { 
          zoomControl: false,
          attributionControl: false,
          minZoom: 3,
          maxZoom: 10
        }).setView([${usLat}, ${usLon}], 5);
        
        // Light base map
        L.tileLayer('${baseTileUrl}', {
          maxZoom: 19
        }).addTo(map);
        ${referenceTileUrl ? `
        // Android-only: non-interactive labels/boundaries layer, kept above
        // the radar precipitation overlay (zIndex 50) via a higher zIndex.
        L.tileLayer('${referenceTileUrl}', {
          maxZoom: 19,
          zIndex: 650,
          attribution: 'Esri, HERE, Garmin, (c) OpenStreetMap contributors, and the GIS user community'
        }).addTo(map);` : ''}
        
        // IEM WMS Layer - using correct layer names and version
        var alertsLayer = L.tileLayer.wms('https://mesonet.agron.iastate.edu/cgi-bin/wms/us/wwa.cgi', {
          layers: 'warnings_c',
          format: 'image/png',
          transparent: true,
          version: '1.3.0',
          opacity: 0.8
        }).addTo(map);
        
        var radarLayer = null;
        var showRadar = true;
        
        // Load radar overlay
        fetch('https://api.rainviewer.com/public/weather-maps.json')
          .then(r => r.json())
          .then(data => {
            var frames = data.radar.past;
            if (frames.length > 0) {
              var latest = frames[frames.length - 1];
              radarLayer = L.tileLayer(
                'https://tilecache.rainviewer.com' + latest.path + '/512/{z}/{x}/{y}/2/1_1.png',
                { opacity: 0.5, zIndex: 50, tileSize: 512, zoomOffset: -1, maxNativeZoom: ${radarMaxNativeZoom === undefined ? 'undefined' : radarMaxNativeZoom} }
              );
              if (showRadar) radarLayer.addTo(map);
            }
          });
        // Toggle radar layer
        document.getElementById('radarBtn').onclick = function() {
          showRadar = !showRadar;
          this.classList.toggle('active', showRadar);
          if (showRadar && radarLayer) {
            radarLayer.addTo(map);
          } else if (radarLayer) {
            map.removeLayer(radarLayer);
          }
        };
        
        document.getElementById('zoomInBtn').onclick = function() { map.zoomIn(); };
        document.getElementById('zoomOutBtn').onclick = function() { map.zoomOut(); };
        
        // Debug: Log when tiles load
        alertsLayer.on('tileload', function(e) {
          console.log('Alert tile loaded:', e.url);
        });
        alertsLayer.on('tileerror', function(e) {
          console.log('Alert tile error:', e.error);
        });
      </script>
    </body>
    </html>
  `;
};

export default function RouteScreen() {
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams();
  const [isMounted, setIsMounted] = useState(false);
  const [routeData, setRouteData] = useState<RouteData | null>(null);
  const [loading, setLoading] = useState(true);
  const [activeTab, setActiveTab] = useState<'conditions' | 'directions' | 'alerts' | 'bridges'>('conditions');
  const [isSpeaking, setIsSpeaking] = useState(false);
  const alerts = useMemo(() => {
    const list = (routeData as any)?.alerts ?? routeData?.hazard_alerts ?? [];
    const arr = Array.isArray(list) ? list : [];
    return Platform.OS === 'android' ? dedupeAlerts(arr) : arr;
  }, [routeData]);
  const hazardSegments = useMemo(() => {
    return Array.isArray(routeData?.turn_by_turn)
      ? routeData.turn_by_turn.filter(step => step?.has_alert)
      : [];
  }, [routeData]);
  const showAllClear = alerts.length === 0 && hazardSegments.length === 0;

  // Compare Routes (Android-only; route.tsx's existing screen/state is otherwise untouched)
  const [showCompareRoutes, setShowCompareRoutes] = useState(false);
  const routeOptions: RouteOption[] = useMemo(
    () => (routeData ? buildRouteOptions(routeData) : []),
    [routeData]
  );
  const hasAlternates = routeOptions.length > 1;
  // Android, tall vehicles: Navigate stays in RouteCast. The directions, map and clearance result all
  // belong to the main route, so that is the one shown; a weather alternate has no directions of its own.
  const tall = useMemo(() => (Platform.OS === 'android' ? tallNavigation(routeData) : null), [routeData]);
  const recommendedOption = useMemo(
    () => (tall ? routeOptions.find((o) => o.index === 0) ?? null : getRecommendedOption(routeOptions, routeData?.weather_reroute)),
    [routeOptions, routeData?.weather_reroute, tall]
  );
  const scrollRef = useRef<ScrollView>(null);
  const jumpToTab = useRef(false);
  const openTab = (tab: 'bridges' | 'directions') => {
    if (activeTab === tab) { scrollRef.current?.scrollTo({ y: tabTop.current, animated: true }); return; }
    jumpToTab.current = true;
    setActiveTab(tab);
  };
  const tabTop = useRef(0);
  const onTabLayout = (event: LayoutChangeEvent) => {
    tabTop.current = event.nativeEvent.layout.y;
    if (!jumpToTab.current) return;
    jumpToTab.current = false;
    scrollRef.current?.scrollTo({ y: tabTop.current, animated: true });
  };


  useEffect(() => {
    console.log('Alerts screen data', {
      alertsLength: alerts?.length ?? 0,
      firstEvent: alerts?.[0]?.event || alerts?.[0]?.properties?.event || null,
      firstHeadline: alerts?.[0]?.headline || alerts?.[0]?.properties?.headline || null,
      hazardSegmentsLength: hazardSegments.length,
      filtersApplied: {
        severity: false,
        type: false,
        note: 'No client-side filtering applied to alerts payload.',
      },
    });
  }, [alerts, hazardSegments]);
  
  // Radar map state
  const [showRadarMap, setShowRadarMap] = useState(false);

  // Mark as mounted on client — prevents React hydration mismatch (#418/#422)
  // caused by useLocalSearchParams returning {} during SSR but the full JSON
  // on the client. Until mounted, we render nothing (same as SSR initial render).
  useEffect(() => { setIsMounted(true); }, []);

  useEffect(() => {
    if (!isMounted) return;
    if (params.routeData) {
      try {
        const data = JSON.parse(params.routeData as string);
        setRouteData(data);
      } catch (e) {
        console.error('Error parsing route data:', e);
      }
    }
    setLoading(false);
  }, [isMounted, params.routeData]);

  // Heartbeat: keep last_seen_at fresh while the route page is open
  useEffect(() => {
    let interval: ReturnType<typeof setInterval>;
    const sendHeartbeat = async () => {
      try {
        const pushToken = await AsyncStorage.getItem('expoPushToken');
        if (!pushToken) return;
        await axios.post(routeApiUrl('notifications/route-monitor/heartbeat'), {
          push_token: pushToken,
        });
      } catch {
        // silently ignore — offline or no monitor registered yet
      }
    };
    sendHeartbeat();
    interval = setInterval(sendHeartbeat, 2 * 60 * 1000); // every 2 min
    return () => clearInterval(interval);
  }, []);

  // Follow-up: fetch NWS hazard alerts — keeps badge count live
  useEffect(() => {
    const routeId = routeData?.id;
    if (!routeId) return;
    let active = true;
    axios
      .get(routeApiUrl(`route/weather/alerts/${routeId}`))
      .then((res) => {
        if (Platform.OS === 'android' && !active) return;
        const payload = res.data || {};
        const fetched: HazardAlert[] = payload.alerts ?? payload.hazard_alerts ?? [];
        if (fetched.length > 0) {
          setRouteData((prev) =>
            prev && (Platform.OS !== 'android' || (active && prev.id === routeId))
              ? { ...prev, hazard_alerts: fetched, alerts: fetched, hazard_status: 'ready' } as any
              : prev
          );
        }
      })
      .catch((e) => console.warn('Alerts follow-up failed:', e.message));
    return () => { active = false; };
  }, [routeData?.id]);

  const speakSummary = async () => {
    if (!routeData) return;
    
    if (isSpeaking) {
      await Speech.stop();
      setIsSpeaking(false);
      return;
    }

    setIsSpeaking(true);
    
    const parts: string[] = [];
    parts.push(`Route from ${routeData.origin} to ${routeData.destination}.`);
    
    if (routeData.total_distance_miles) {
      parts.push(
        Platform.OS === 'android'
          ? `Total distance: ${formatDistanceMiles(routeData.total_distance_miles).replace(' mi', ' miles').replace(' ft', ' feet')}.`
          : `Total distance: ${Math.round(routeData.total_distance_miles)} miles.`
      );
    }
    if (routeData.total_duration_minutes) {
      parts.push(`Estimated time: ${formatDuration(routeData.total_duration_minutes)}.`);
    }
    
    // Safety score
    if (routeData.safety_score) {
      parts.push(`Safety score: ${routeData.safety_score.overall_score} out of 100. Risk level: ${routeData.safety_score.risk_level}.`);
    }
    
    // Road conditions
    if (routeData.road_condition_summary) {
      parts.push(routeData.road_condition_summary);
    }
    
    // Reroute recommendation
    if (routeData.reroute_recommended && routeData.reroute_reason) {
      parts.push(`Warning! Reroute recommended. ${routeData.reroute_reason}`);
    }
    
    // Hazards
    if (alerts?.length > 0) {
      parts.push(`${alerts.length} weather hazards along your route.`);
      alerts.slice(0, 3).forEach(alert => {
        parts.push(`${alert.countdown_text}. ${alert.recommendation}`);
      });
    }
    
    Speech.speak(parts.join(' '), {
      language: 'en-US',
      rate: 0.9,
      onDone: () => setIsSpeaking(false),
      onError: () => setIsSpeaking(false),
    });
  };

  const openInMaps = () => {
    if (!routeData) return;
    // Android: the web Directions URL (origin=...&destination=...) is Google's documented
    // trip-PREVIEW mechanism — it never auto-launches live navigation, regardless of whether
    // origin is set or omitted. The native `google.navigation:q=` intent is the only mechanism
    // that launches LIVE navigation, but it has no origin param at all (always starts from the
    // device's real GPS position), so it is only ever correct when the user's chosen origin IS
    // the device's current location — using it for any manually entered address would silently
    // discard that origin, which is the exact bug fixed in a8c92beb.
    if (Platform.OS === 'android') {
      if (isCurrentLocationOrigin(routeData.origin)) {
        Linking.openURL(buildNativeNavigationIntent(routeData.destination));
        return;
      }
      const requiredStops = (routeData.stops || []).map((s) => s.location).filter(Boolean);
      Linking.openURL(buildGoogleMapsDirectionsUrl(routeData.origin, routeData.destination, requiredStops));
      return;
    }
    const url = Platform.select({
      ios: `maps://app?saddr=${encodeURIComponent(routeData.origin)}&daddr=${encodeURIComponent(routeData.destination)}`,
      default: `https://www.google.com/maps/dir/${encodeURIComponent(routeData.origin)}/${encodeURIComponent(routeData.destination)}`,
    });
    Linking.openURL(url);
  };

  // Compare Routes navigation handoff for a NON-primary route (Android only). The primary
  // route's own "Start Navigation" behavior above is unchanged. Required user-entered stops
  // are always included and never displaced by the auto-generated shaping waypoints; Google
  // Maps still computes its own path through them — this biases it toward the selected road,
  // it does not guarantee exact route preservation.
  //
  // An alternate generated by explicitly avoiding tolls/highways gets the avoid preference
  // applied on top of whichever dispatch mechanism openInMaps() itself would use (native LIVE
  // intent for a Current Location origin, explicit-origin web Directions URL/Preview for any
  // manually entered address) — see openInMaps()'s own comment for why both exist. This is
  // still NOT a guarantee of the exact RouteCast route — Google Maps can still choose a
  // different specific road even while honoring the avoid preference, which is why the
  // disclaimer below is shown unconditionally for every non-primary selection, regardless of
  // generation method.
  // Android: every handoff to Google Maps for a trip with a vehicle height first shows a
  // clearance warning the driver must acknowledge. Trips without a height open as before.
  const withClearanceWarning = (go: () => void) => {
    if (Platform.OS !== 'android' || !routeData) return go();
    const warning = navigationClearanceWarning(tripVehicle(routeData), routeData.bridge_clearance_alerts, tall?.planned);
    if (!warning) return go();
    Alert.alert(warning.title, warning.message, [
      { text: 'Cancel', style: 'cancel' },
      { text: warning.confirm, style: 'destructive', onPress: go },
    ], { cancelable: true });
  };

  const openInMapsForRoute = (option: RouteOption) => {
    if (!routeData) return;
    if (option.index === 0) {
      openInMaps();
      return;
    }
    const requiredStops = (routeData.stops || []).map((s) => s.location).filter(Boolean);
    const avoidParam = getMapsAvoidParam(option.generationMethod);
    if (Platform.OS === 'android' && avoidParam) {
      if (isCurrentLocationOrigin(routeData.origin)) {
        Linking.openURL(buildNativeNavigationIntent(routeData.destination, avoidParam));
        return;
      }
      Linking.openURL(buildGoogleMapsDirectionsUrl(routeData.origin, routeData.destination, requiredStops, [avoidParam]));
      return;
    }
    // Generic (non-avoid) alternates are only ever waypoint-biased — there is no native
    // live-navigation intent that accepts waypoints, so a Current Location origin here still
    // falls back to the Preview-mode Directions URL (origin omitted, same as a true GPS start)
    // rather than losing the route-shaping waypoints entirely.
    const origin = isCurrentLocationOrigin(routeData.origin) ? null : routeData.origin;
    const coords = decodePolyline(option.routeGeometry);
    const waypoints = buildNavigationWaypoints(requiredStops, coords);
    const url = buildGoogleMapsDirectionsUrl(origin, routeData.destination, waypoints);
    Linking.openURL(url);
  };


  const shareRoute = async () => {
    if (!routeData) return;
    
    let message = `🚗 ROUTECAST ROAD CONDITIONS\n\n`;
    message += `📍 ${routeData.origin} → ${routeData.destination}\n`;
    message += `📏 ${Platform.OS === 'android' ? formatDistanceMiles(routeData.total_distance_miles) : `${routeData.total_distance_miles} mi`} | ⏱ ${routeData.total_duration_minutes ? formatDuration(routeData.total_duration_minutes) : 'N/A'}\n\n`;
    
    if (routeData.safety_score) {
      message += `🛡 Safety Score: ${routeData.safety_score.overall_score}/100 (${routeData.safety_score.risk_level.toUpperCase()})\n`;
    }
    
    message += `\n🛣 Road Conditions:\n${routeData.road_condition_summary || 'Good conditions'}\n`;
    
    if (routeData.reroute_recommended) {
      message += `\n⚠️ REROUTE RECOMMENDED: ${routeData.reroute_reason}\n`;
    }
    
    try {
      if (Platform.OS === 'web' && navigator.clipboard) {
        await navigator.clipboard.writeText(message);
        alert('Copied to clipboard!');
      } else {
        await Share.share({ message, title: 'Routecast Road Conditions' });
      }
    } catch (e) {
      console.error('Share error:', e);
    }
  };

  if (!isMounted || loading) {
    return (
      <View style={styles.loadingContainer}>
        <ActivityIndicator size="large" color="#eab308" />
        <Text style={styles.loadingText}>Loading route conditions...</Text>
      </View>
    );
  }

  if (!routeData) {
    return (
      <View style={styles.errorContainer}>
        <Ionicons name="alert-circle" size={48} color="#ef4444" />
        <Text style={styles.errorText}>Unable to load route data</Text>
        <TouchableOpacity style={styles.backButton} onPress={() => router.replace('/')}>
          <Text style={styles.backButtonText}>Go Back</Text>
        </TouchableOpacity>
      </View>
    );
  }

  const getSafetyColor = (score: number) => {
    if (score >= 80) return '#22c55e';
    if (score >= 60) return '#eab308';
    if (score >= 40) return '#f97316';
    return '#ef4444';
  };

  const mapsButton = (
    <TouchableOpacity
      style={[styles.openMapsBtn, tall && styles.openMapsBtnSecondary]}
      onPress={() => withClearanceWarning(() => (Platform.OS === 'android' && recommendedOption ? openInMapsForRoute(recommendedOption) : openInMaps()))}
    >
      <Ionicons name="navigate" size={20} color="#fff" />
      <Text style={styles.openMapsText}>{tall ? 'Google Maps (ignores height)' : 'Open in Maps App'}</Text>
    </TouchableOpacity>
  );

  return (
    <View style={styles.container}>
      {/* Compact Header */}
      <View style={[styles.header, { paddingTop: (Platform.OS === 'ios' ? insets.top + 24 : 16) }]}>
        <TouchableOpacity onPress={() => router.replace('/')} style={styles.backBtn}>
          <Ionicons name="arrow-back" size={24} color="#fff" />
          <Text style={styles.backText}>Back</Text>
        </TouchableOpacity>
        <View style={styles.headerActions}>
          <TouchableOpacity onPress={() => setShowRadarMap(true)} style={styles.radarBtn}>
            <Ionicons name="radio-outline" size={18} color="#22c55e" />
            <Text style={styles.radarBtnText}>Radar</Text>
          </TouchableOpacity>
          <TouchableOpacity onPress={speakSummary} style={styles.speakBtn}>
            <Ionicons name={isSpeaking ? "stop-circle" : "volume-high"} size={22} color={isSpeaking ? "#ef4444" : "#60a5fa"} />
          </TouchableOpacity>
          <TouchableOpacity onPress={shareRoute} style={styles.shareBtn}>
            <Ionicons name="share-outline" size={22} color="#fff" />
          </TouchableOpacity>
        </View>
      </View>

      {/* Route Stats Bar */}
      <View style={styles.statsBar}>
        <View style={styles.statItem}>
          <Ionicons name="speedometer-outline" size={16} color="#60a5fa" />
          <Text style={styles.statValue}>{Platform.OS === 'android'
                ? formatDistanceMiles(routeData.total_distance_miles)
                : routeData.total_distance_miles ? `${Math.round(routeData.total_distance_miles)} mi` : '--'}</Text>
        </View>
        <View style={styles.statDivider} />
        <View style={styles.statItem}>
          <Ionicons name="time-outline" size={16} color="#60a5fa" />
          <Text style={styles.statValue}>{routeData.total_duration_minutes ? formatDuration(routeData.total_duration_minutes) : '--'}</Text>
        </View>
      </View>

      {/* View Recommended Route Map — Android only. Shows ONLY the recommended route: no other
          route lines, no numbered pills, no tap-to-select controls. RouteCast keeps evaluating
          every alternative internally, but this view (like the default results screen) never
          displays them — it exists purely so the driver can see the recommended path, start/
          end points, and relevant weather-warning areas on a map. */}
      {Platform.OS === 'android' && showCompareRoutes && recommendedOption && (
        <Modal transparent animationType="slide">
          <View style={styles.radarModalOverlay}>
            <View style={styles.radarModalContent}>
              <View style={styles.radarHeader}>
                <View style={styles.radarHeaderLeft}>
                  <Ionicons name="map-outline" size={24} color="#60a5fa" />
                  <Text style={styles.radarTitle}>{tall ? 'Route Map' : 'Recommended Route Map'}</Text>
                </View>
                <TouchableOpacity onPress={() => setShowCompareRoutes(false)}>
                  <Ionicons name="close" size={28} color="#fff" />
                </TouchableOpacity>
              </View>

              <View style={styles.compareMapWrapFull}>
                <RecommendedRouteMap route={recommendedOption} />
              </View>
            </View>
          </View>
        </Modal>
      )}

      {/* Radar Map Modal */}
      {showRadarMap && (
        <Modal transparent animationType="slide">
          <View style={styles.radarModalOverlay}>
            <View style={styles.radarModalContent}>
              <View style={[styles.radarHeader, Platform.OS === 'ios' ? { paddingTop: insets.top + 8 } : {}]}>
                <View style={styles.radarHeaderLeft}>
                  <Ionicons name="radio-outline" size={24} color="#22c55e" />
                  <Text style={styles.radarTitle}>Live Weather Radar</Text>
                </View>
                <TouchableOpacity onPress={() => setShowRadarMap(false)}>
                  <Ionicons name="close" size={28} color="#fff" />
                </TouchableOpacity>
              </View>
              
              {Platform.OS === 'web' ? (
                <iframe
                  srcDoc={generateRadarMapHtml(
                    routeData.waypoints[Math.floor(routeData.waypoints.length / 2)]?.waypoint.lat || 39.8283,
                    routeData.waypoints[Math.floor(routeData.waypoints.length / 2)]?.waypoint.lon || -98.5795
                  )}
                  style={{ flex: 1, border: 'none', width: '100%', height: '100%', touchAction: 'none' }}
                  allowFullScreen
                />
              ) : (
                <WebView
                  source={{ html: generateRadarMapHtml(
                    routeData.waypoints[Math.floor(routeData.waypoints.length / 2)]?.waypoint.lat || 39.8283,
                    routeData.waypoints[Math.floor(routeData.waypoints.length / 2)]?.waypoint.lon || -98.5795
                  )}}
                  style={styles.radarWebView}
                  javaScriptEnabled={true}
                  domStorageEnabled={true}
                  scalesPageToFit={true}
                  scrollEnabled={false}
                  bounces={false}
                  overScrollMode="never"
                  nestedScrollEnabled={false}
                  setBuiltInZoomControls={false}
                  setDisplayZoomControls={false}
                />
              )}
            </View>
          </View>
        </Modal>
      )}

      {/* Android: clearance banner on every trip with a vehicle height or Trucker Mode. */}
      {Platform.OS === 'android' && (() => {
        const banner = routeClearanceBanner(tripVehicle(routeData), routeData.bridge_clearance_alerts,
          routeData.bridge_alerts_enabled, routeData.bridge_check_succeeded, routeData);
        if (!banner) return null;
        const danger = banner.tone === 'danger', info = banner.tone === 'info', light = danger || info;
        return (
          <View accessible accessibilityRole="alert" accessibilityLabel={banner.title + '. ' + banner.detail}
            style={[styles.clearanceBanner, danger ? styles.clearanceBannerDanger : info ? styles.clearanceBannerInfo : styles.clearanceBannerWarning]}>
            <Ionicons name={danger ? 'warning' : info ? 'information-circle' : 'alert-circle'} size={26} color={light ? '#fff' : '#1c1917'} />
            <View style={{ flex: 1, marginLeft: 12 }}>
              <Text style={[styles.clearanceBannerTitle, { color: light ? '#fff' : '#1c1917' }]}>{banner.title}</Text>
              <Text style={[styles.clearanceBannerText, { color: danger ? '#fee2e2' : info ? '#dbeafe' : '#292524' }]}>{banner.detail}</Text>
            </View>
          </View>
        );
      })()}

      {/* Reroute Warning — iOS only. On Android this is superseded by the Recommended Route
          section above, which covers both the "safer alternate found" and "no safer
          alternate" cases with a route-specific Navigate action; iOS is unchanged. */}
      {Platform.OS !== 'android' && routeData.reroute_recommended && (
        <TouchableOpacity style={styles.rerouteWarning} onPress={() => withClearanceWarning(openInMaps)}>
          <View style={styles.rerouteIcon}>
            <Ionicons name="warning" size={24} color="#fff" />
          </View>
          <View style={styles.rerouteText}>
            <Text style={styles.rerouteTitle}>⚠️ REROUTE RECOMMENDED</Text>
            <Text style={styles.rerouteReason} numberOfLines={2}>{routeData.reroute_reason}</Text>
          </View>
          <Ionicons name="navigate" size={20} color="#fff" />
        </TouchableOpacity>
      )}

      {/* Features Row */}
      <View style={[styles.proFeaturesRow, Platform.OS === 'android' && styles.proFeaturesRowAndroid]}>
        {/* Boondockers */}
        <TouchableOpacity 
          style={[styles.proFeatureCard, Platform.OS === 'android' && styles.proFeatureCardAndroid]}
          onPress={() => router.push('/boondockers')}
        >
          <View style={[styles.proFeatureIcon, Platform.OS === 'android' && styles.proFeatureIconAndroid, { backgroundColor: '#8b4513' }]}>
            <Ionicons name="bonfire" size={Platform.OS === 'android' ? 16 : 20} color="#fff" />
          </View>
          <Text
            style={[styles.proFeatureTitle, Platform.OS === 'android' && styles.proFeatureTitleAndroid]}
            numberOfLines={2}
          >
            Boondockers
          </Text>
        </TouchableOpacity>

        {/* Tractor Trailer */}
        <TouchableOpacity 
          style={[styles.proFeatureCard, Platform.OS === 'android' && styles.proFeatureCardAndroid]}
          onPress={() => router.push('/tractor-trailer')}
        >
          <View style={[styles.proFeatureIcon, Platform.OS === 'android' && styles.proFeatureIconAndroid, { backgroundColor: '#3b82f6' }]}>
            <Ionicons name="bus" size={Platform.OS === 'android' ? 16 : 20} color="#fff" />
          </View>
          <Text
            style={[styles.proFeatureTitle, Platform.OS === 'android' && styles.proFeatureTitleAndroid]}
            numberOfLines={2}
          >
            Tractor Trailer
          </Text>
        </TouchableOpacity>

        {/* How To Use */}
        <TouchableOpacity 
          style={[styles.proFeatureCard, Platform.OS === 'android' && styles.proFeatureCardAndroid]}
          onPress={() => router.push('/how-to-use')}
        >
          <View style={[styles.proFeatureIcon, Platform.OS === 'android' && styles.proFeatureIconAndroid, { backgroundColor: '#8b5cf6' }]}>
            <Ionicons name="help-circle" size={Platform.OS === 'android' ? 16 : 20} color="#fff" />
          </View>
          <Text
            style={[styles.proFeatureTitle, Platform.OS === 'android' && styles.proFeatureTitleAndroid]}
            numberOfLines={2}
          >
            How To Use
          </Text>
        </TouchableOpacity>
      </View>

      {/* Tabs */}
      <View style={styles.tabs}>
        <TouchableOpacity 
          style={[styles.tab, activeTab === 'conditions' && styles.tabActive]}
          onPress={() => setActiveTab('conditions')}
        >
          <Ionicons name="car" size={16} color={activeTab === 'conditions' ? '#eab308' : '#6b7280'} />
          <Text style={[styles.tabText, activeTab === 'conditions' && styles.tabTextActive]}>Road</Text>
        </TouchableOpacity>
        <TouchableOpacity 
          style={[styles.tab, activeTab === 'bridges' && styles.tabActive]}
          onPress={() => setActiveTab('bridges')}
        >
          <Ionicons name="git-commit-outline" size={16} color={activeTab === 'bridges' ? '#f59e0b' : '#6b7280'} />
          <Text style={[styles.tabText, activeTab === 'bridges' && styles.tabTextActive]}>Bridge Alerts</Text>
          {routeData.bridge_clearance_alerts && routeData.bridge_clearance_alerts.length > 0 && (
            <View style={[styles.tabBadge, { backgroundColor: '#f59e0b' }]}>
              <Text style={styles.tabBadgeText}>{routeData.bridge_clearance_alerts.length}</Text>
            </View>
          )}
        </TouchableOpacity>
        <TouchableOpacity 
          style={styles.tab}
          onPress={() => router.push({ pathname: '/route-alerts', params: { routeData: params.routeData as string } })}
        >
          <Ionicons name="warning" size={16} color={activeTab === 'alerts' ? '#ef4444' : '#6b7280'} />
          <Text style={[styles.tabText, activeTab === 'alerts' && styles.tabTextActive]}>Weather</Text>
          {alerts?.length > 0 && (
            <View style={styles.tabBadge}>
              <Text style={styles.tabBadgeText}>{alerts.length}</Text>
            </View>
          )}
        </TouchableOpacity>
        <TouchableOpacity 
          style={[styles.tab, activeTab === 'directions' && styles.tabActive]}
          onPress={() => setActiveTab('directions')}
        >
          <Ionicons name="navigate" size={16} color={activeTab === 'directions' ? '#eab308' : '#6b7280'} />
          <Text style={[styles.tabText, activeTab === 'directions' && styles.tabTextActive]}>Nav</Text>
        </TouchableOpacity>
      </View>

      {/* Content */}
      <ScrollView ref={scrollRef} style={styles.content} showsVerticalScrollIndicator={false}>

        {/* Recommended Route — Android only, shown first regardless of active tab, so the
            driver sees ONE recommendation immediately, never a list of alternatives to
            compare themselves. RecommendedRouteSection is a small, dependency-free component
            (no advisory expand/collapse, no per-route-type labels) — "View Recommended Route
            Map" below shows ONLY this same route on a map, never the other internally-
            calculated alternatives. Lives inside this ScrollView so it can never push
            tabs/content off-screen. */}
        {Platform.OS === 'android' && recommendedOption && (
          <RecommendedRouteSection
            recommended={recommendedOption}
            weatherReroute={routeData.weather_reroute}
            hasAlternates={hasAlternates}
            onOpenRouteMap={() => setShowCompareRoutes(true)}
            tall={tall}
          />
        )}

        {/* Road Conditions Tab */}
        {activeTab === 'conditions' && (
          <View style={styles.conditionsTab}>
            {/* Road Condition Summary */}
            <View style={styles.conditionSummary}>
              <Text style={styles.conditionSummaryText}>
                {routeData.road_condition_summary || '✅ Good road conditions expected'}
              </Text>
            </View>

            {/* Waypoint Road Conditions */}
            <Text style={styles.sectionTitle}>🛣️ Road Conditions Along Route</Text>
            <Text style={styles.sectionSubtitle}>Weather-based road surface conditions</Text>
            {routeData.waypoints.map((wp, index) => {
              // Single source of truth: alerts checked first, then weather.
              // resolveRoutePointCondition mirrors backend derive_road_condition priority.
              const {
                condIcon,
                condLabel,
                condColor,
                condDesc,
                roadSurface,
                hazardAlert,
              } = resolveRoutePointCondition(wp);

              const mileMarker = Math.round(wp.waypoint.distance_from_start || 0);
              const locationName = wp.waypoint.name || 'Unknown';
              
              return (
                <View key={index} style={styles.conditionCard}>
                  <View style={styles.conditionCardMain}>
                    <View style={styles.mileMarkerBox}>
                      <Text style={styles.mileMarkerLabel}>MILE</Text>
                      <Text style={styles.mileMarkerNumber}>{mileMarker}</Text>
                    </View>
                    <View style={[styles.conditionBadge, { backgroundColor: condColor }]}>
                      <Text style={styles.conditionIcon}>{condIcon}</Text>
                      <Text style={styles.conditionLabel}>{condLabel}</Text>
                    </View>
                    <View style={styles.conditionInfo}>
                      <Text style={styles.conditionLocation} numberOfLines={1}>
                        {locationName}
                      </Text>
                      <Text style={styles.conditionDesc}>{condDesc}</Text>
                      <Text style={styles.roadSurface}>{roadSurface}</Text>
                      <Text style={styles.conditionWeather}>
                        {wp.weather?.temperature}°F • {wp.weather?.conditions || 'Clear'}
                      </Text>
                    </View>
                  </View>
                  {hazardAlert && (
                    <View style={styles.alertBadgeRow}>
                      <Text style={styles.alertBadgeText}>
                        ⚠️ NWS Alert: {hazardAlert.event || 'Weather Alert'}
                      </Text>
                    </View>
                  )}
                </View>
              );
            })}
          </View>
        )}

        {/* Bridge Height Hazards Tab */}
        {activeTab === 'bridges' && (() => {
          const bridgeAlerts = routeData.bridge_clearance_alerts || [];
          const bridgeDisplayState = bridgePanel(
            Platform.OS,
            bridgeAlerts.length > 0,
            routeData.bridge_alerts_enabled,
            routeData.bridge_check_succeeded,
            routeData.trucker_warnings?.length ?? 0
          );
          return (
          <View style={styles.bridgesTab} onLayout={onTabLayout}>
            <Text style={styles.sectionTitle}>Bridge Height Hazards</Text>
            <Text style={styles.sectionSubtitle}>Low clearances that may affect your vehicle</Text>
            
            {bridgeDisplayState === 'has_alerts' && Platform.OS === 'android' ? (
              <>
                <Text style={styles.bridgeListNote}>
                  {routeData.routing_provider === 'here' ? 'From HERE truck map records.' : 'From OpenStreetMap clearance records.'} "On this route" means the record lies on the route line.
                  "Near this route" means it was found nearby and may or may not be on the route.
                </Text>
                {classifyBridges(bridgeAlerts as unknown as Record<string, unknown>[], routeData.route_geometry).map((row, index) => {
                  const red = row.severity === 'too_low';
                  const amber = row.severity === 'tight' || row.severity === 'low' || row.severity === 'unknown';
                  const color = red ? '#ef4444' : amber ? '#f59e0b' : '#94a3b8';
                  return (
                    <View key={index} style={[styles.bridgeCard, { borderLeftWidth: 4, borderLeftColor: color }]}
                      accessible accessibilityLabel={`${row.name}. ${SEVERITY_TEXT[row.severity]}. ${row.placement === 'on_route' ? 'On this route' : 'Near this route'}. ${row.distance_text}.`}>
                      <View style={styles.bridgeHeader}>
                        <View style={styles.bridgeIconBox}>
                          <Ionicons name={red ? 'warning' : amber ? 'alert-circle' : 'information-circle'} size={24} color={color} />
                        </View>
                        <View style={styles.bridgeInfo}>
                          <Text style={styles.bridgeName}>{row.name}</Text>
                          <Text style={styles.bridgeDistance}>
                            {row.placement === 'on_route' ? 'On this route' : 'Near this route, may not be on it'} · {row.distance_text}
                          </Text>
                        </View>
                      </View>
                      <View style={styles.bridgeClearanceRow}>
                        <View style={styles.clearanceBox}>
                          <Text style={styles.clearanceLabel}>CLEARANCE</Text>
                          <Text style={styles.clearanceValue}>{row.clearance_ft != null ? row.clearance_ft.toFixed(1) + ' ft' : 'Unknown'}</Text>
                        </View>
                        <View style={styles.clearanceDivider} />
                        <View style={styles.clearanceBox}>
                          <Text style={styles.clearanceLabel}>YOUR HEIGHT</Text>
                          <Text style={styles.clearanceValue}>{row.vehicle_height_ft != null ? row.vehicle_height_ft.toFixed(1) + ' ft' : 'Unknown'}</Text>
                        </View>
                      </View>
                      <Text style={[styles.bridgeSeverityText, { color }]}>
                        {SEVERITY_TEXT[row.severity]}{row.margin_ft != null ? ` (${row.margin_ft >= 0 ? '+' : ''}${row.margin_ft.toFixed(1)} ft)` : ''}
                      </Text>
                    </View>
                  );
                })}
              </>
            ) : bridgeDisplayState === 'has_alerts' ? (
              <>
                {bridgeAlerts.map((alert, index) => (
                  <View key={index} style={styles.bridgeCard}>
                    <View style={styles.bridgeHeader}>
                      <View style={styles.bridgeIconBox}>
                        <Ionicons name="warning" size={24} color="#f59e0b" />
                      </View>
                      <View style={styles.bridgeInfo}>
                        <Text style={styles.bridgeName}>{alert.bridge_name}</Text>
                        <Text style={styles.bridgeDistance}>{Math.round(alert.distance_miles)} miles ahead</Text>
                      </View>
                    </View>
                    
                    <View style={styles.bridgeClearanceRow}>
                      <View style={styles.clearanceBox}>
                        <Text style={styles.clearanceLabel}>CLEARANCE</Text>
                        <Text style={styles.clearanceValue}>{alert.clearance_ft.toFixed(1)} ft</Text>
                      </View>
                      <View style={styles.clearanceDivider} />
                      <View style={styles.clearanceBox}>
                        <Text style={styles.clearanceLabel}>YOUR HEIGHT</Text>
                        <Text style={styles.clearanceValueDanger}>{alert.vehicle_height_ft.toFixed(1)} ft</Text>
                      </View>
                    </View>
                    
                    <View style={styles.bridgeWarning}>
                      <Ionicons name="alert-circle" size={18} color="#fecaca" />
                      <Text style={styles.bridgeWarningText}>{alert.warning}</Text>
                    </View>
                  </View>
                ))}
              </>
            ) : bridgeDisplayState === 'could_not_verify' ? (
              <View style={styles.noBridgeAlerts}>
                <Ionicons name="alert-circle" size={64} color="#f59e0b" />
                <Text style={[styles.noBridgeTitle, Platform.OS === 'android' && { color: '#f59e0b' }]}>Clearance Could Not Be Verified</Text>
                <Text style={styles.noBridgeText}>
                  Bridge clearance data was unavailable for this route. This is NOT a confirmation
                  that the route is clear — watch for low-clearance warning signs and verify manually.
                </Text>
              </View>
            ) : Platform.OS === 'android' ? (
              <View style={styles.noBridgeAlerts}>
                <Ionicons name="information-circle" size={64} color="#f59e0b" />
                <Text style={[styles.noBridgeTitle, { color: '#f59e0b' }]}>
                  {bridgeDisplayState === 'confirmed_clear' ? 'No mapped low bridges returned' : 'Clearance not verified'}
                </Text>
                <Text style={styles.noBridgeText}>
                  {bridgeDisplayState === 'confirmed_clear'
                    ? 'Map coverage can be incomplete. Verify posted clearances before travel.'
                    : 'Check Trucker Mode and your measured vehicle height. No verified clearance result is available.'}
                </Text>
              </View>
            ) : (
              <View style={styles.noBridgeAlerts}>
                <Ionicons name="checkmark-circle" size={64} color="#22c55e" />
                <Text style={styles.noBridgeTitle}>All Clear!</Text>
                <Text style={styles.noBridgeText}>
                  {bridgeDisplayState === 'legacy_warnings'
                    ? "No low bridges detected for your vehicle height."
                    : "Enable Trucker Mode and enter your vehicle height on the home screen to see bridge clearance alerts."}
                </Text>
              </View>
            )}
            
            {/* ── Truck Operational Alerts ────────────────────────────── */}
            {routeData.trucker_warnings && routeData.trucker_warnings.length > 0 && (
              <View style={styles.truckOpsSection}>
                <View style={styles.truckOpsSectionHeader}>
                  <Ionicons name="bus-outline" size={18} color="#f59e0b" />
                  <Text style={styles.truckOpsSectionTitle}>Truck Operational Alerts</Text>
                  <View style={styles.truckOpsBadge}>
                    <Text style={styles.truckOpsBadgeText}>{routeData.trucker_warnings.length}</Text>
                  </View>
                </View>
                {(routeData.trucker_warnings as string[]).map((warning: string, idx: number) => {
                  const wLow = warning.toLowerCase();
                  let icon: any = 'alert-circle-outline';
                  let iconColor = '#f59e0b';
                  if (wLow.includes('chain') || wLow.includes('traction law')) { icon = 'link'; iconColor = '#ef4444'; }
                  else if (wLow.includes('ice') || wLow.includes('icy') || wLow.includes('freez')) { icon = 'snow'; iconColor = '#60a5fa'; }
                  else if (wLow.includes('wind') || wLow.includes('crosswind')) { icon = 'flag'; iconColor = '#f59e0b'; }
                  else if (wLow.includes('bridge') || wLow.includes('clearance') || wLow.includes('reroute')) { icon = 'git-commit-outline'; iconColor = '#ef4444'; }
                  return (
                    <View key={idx} style={styles.truckOpsRow}>
                      <Ionicons name={icon} size={16} color={iconColor} style={{ marginTop: 1 }} />
                      <Text style={styles.truckOpsText}>{warning}</Text>
                    </View>
                  );
                })}
              </View>
            )}

            <View style={styles.bridgeDisclaimer}>
              <Ionicons name="information-circle" size={18} color="#6b7280" />
              <Text style={styles.bridgeDisclaimerText}>
                Bridge data is for reference only. Always verify with current signage. Some temporary restrictions may not be reflected.
              </Text>
            </View>
          </View>
          );
        })()}

        {/* Turn-by-Turn Directions Tab */}
        {activeTab === 'directions' && (
          <View style={styles.directionsTab} onLayout={onTabLayout}>
            {tall ? <Text style={styles.tallNote}>{tall.note}</Text> : mapsButton}

            <Text style={styles.sectionTitle}>Turn-by-Turn with Road Conditions</Text>
            
            {routeData.turn_by_turn && routeData.turn_by_turn.length > 0 ? (
              routeData.turn_by_turn.map((step, index) => (
                <View key={index} style={[styles.stepCard, step.has_alert && styles.stepCardAlert]}>
                  <View style={styles.stepIcon}>
                    <Ionicons 
                      name={getManeuverIcon(step.maneuver) as any} 
                      size={20} 
                      color={step.has_alert ? '#ef4444' : '#60a5fa'} 
                    />
                  </View>
                  <View style={styles.stepContent}>
                    <Text style={styles.stepInstruction}>{step.instruction}</Text>
                    <Text style={styles.stepRoad}>{step.road_name}</Text>
                    <View style={styles.stepMeta}>
                      <Text style={styles.stepDistance}>{Platform.OS === 'android' ? formatDistanceMiles(step.distance_miles) : `${step.distance_miles} mi`}</Text>
                      {step.road_condition && (
                        <View style={[styles.stepConditionBadge, { backgroundColor: step.road_condition.color }]}>
                          <Text style={styles.stepConditionText}>
                            {step.road_condition.icon} {step.road_condition.label}
                          </Text>
                        </View>
                      )}
                      {step.temperature && (
                        <Text style={styles.stepTemp}>{step.temperature}°F</Text>
                      )}
                    </View>
                  </View>
                </View>
              ))
            ) : (
              <View style={styles.noDirections}>
                <Ionicons name="navigate-outline" size={48} color="#6b7280" />
                <Text style={styles.noDirectionsText}>{tall ? 'Turn-by-turn directions are not available for this route.' : 'Tap "Open in Maps App" for navigation'}</Text>
              </View>
            )}
            {tall && mapsButton}
          </View>
        )}

        {/* Alerts Tab – navigates to full-screen route-alerts.tsx */}

                <View style={styles.bottomPadding} />
      </ScrollView>

      {/* Bottom Action Bar — the ONE persistent, always-visible navigation control in the
          whole screen. On Android, the middle button always reads/launches the backend's
          recommended route (there is no manual route selection left anywhere in the UI —
          the old multi-route map/pill-selection interface was removed, so this can never
          diverge from what the Recommended Route card/map show). iOS keeps the original,
          unchanged "Start Navigation" behavior for the primary route. */}
      {Platform.OS === 'android' && recommendedOption && recommendedOption.index !== 0 && (
        <Text style={styles.compareCaveatText}>
          Google Maps will calculate its own path to this destination — even with a route-avoidance preference applied, it may not exactly match the route shown here.
        </Text>
      )}
      <View style={[styles.actionBar, Platform.OS === 'android' ? { paddingBottom: getActionBarBottomPadding(insets.bottom) } : {}]}>
        <TouchableOpacity style={styles.actionBtn} onPress={shareRoute}>
          <Ionicons name="share-outline" size={22} color="#fff" />
          <Text style={styles.actionText}>Share</Text>
        </TouchableOpacity>
        <TouchableOpacity
          style={[styles.navBtn, tall?.blocked && { backgroundColor: '#b91c1c' }]}
          onPress={() => (tall ? openTab(tall.target) : withClearanceWarning(() => (Platform.OS === 'android' && recommendedOption ? openInMapsForRoute(recommendedOption) : openInMaps())))}
        >
          <Ionicons name={tall?.blocked ? 'warning' : tall ? 'list' : 'navigate'} size={24} color="#fff" />
          <Text style={styles.navText}>
            {tall ? tall.button : Platform.OS === 'android' && recommendedOption
              ? getNavigationButtonLabel(recommendedOption, routeOptions, recommendedOption)
              : 'Start Navigation'}
          </Text>
        </TouchableOpacity>
        <TouchableOpacity style={styles.actionBtn} onPress={speakSummary}>
          <Ionicons name={isSpeaking ? "stop" : "volume-high"} size={22} color="#fff" />
          <Text style={styles.actionText}>{isSpeaking ? 'Stop' : 'Listen'}</Text>
        </TouchableOpacity>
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
    justifyContent: 'center',
    alignItems: 'center',
  },
  loadingText: {
    color: '#a1a1aa',
    marginTop: 16,
    fontSize: 14,
  },
  errorContainer: {
    flex: 1,
    backgroundColor: '#18181b',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 20,
  },
  errorText: {
    color: '#ef4444',
    fontSize: 16,
    marginTop: 12,
  },
  backButton: {
    marginTop: 20,
    paddingHorizontal: 20,
    paddingVertical: 10,
    backgroundColor: '#3f3f46',
    borderRadius: 8,
  },
  backButtonText: {
    color: '#fff',
    fontSize: 14,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 12,
    paddingVertical: 10,
    backgroundColor: '#27272a',
    borderBottomWidth: 1,
    borderBottomColor: '#3f3f46',
  },
  backBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 6,
    gap: 4,
  },
  backText: {
    color: '#60a5fa',
    fontSize: 14,
    fontWeight: '600',
  },
  headerActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  shareBtn: {
    padding: 6,
  },
  statsBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#1f1f23',
    paddingVertical: 10,
    paddingHorizontal: 16,
    gap: 16,
  },
  statItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  statValue: {
    color: '#fff',
    fontSize: 14,
    fontWeight: '600',
  },
  statDivider: {
    width: 1,
    height: 16,
    backgroundColor: '#3f3f46',
  },
  headerCenter: {
    flex: 1,
    marginHorizontal: 12,
  },
  headerTitle: {
    color: '#fff',
    fontSize: 16,
    fontWeight: '700',
  },
  headerSubtitle: {
    color: '#a1a1aa',
    fontSize: 12,
    marginTop: 2,
  },
  speakBtn: {
    padding: 6,
  },
  safetyBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#27272a',
    marginHorizontal: 16,
    marginTop: 12,
    borderRadius: 12,
    padding: 14,
    borderLeftWidth: 5,
  },
  safetyLeft: {
    alignItems: 'center',
    marginRight: 16,
  },
  safetyScore: {
    fontSize: 32,
    fontWeight: '800',
  },
  safetyLabel: {
    color: '#6b7280',
    fontSize: 10,
    fontWeight: '600',
  },
  safetyRight: {
    flex: 1,
  },
  safetyRisk: {
    color: '#fff',
    fontSize: 14,
    fontWeight: '700',
  },
  safetyVehicle: {
    color: '#a1a1aa',
    fontSize: 12,
    marginTop: 2,
  },
  bridgeListNote: { color: '#94a3b8', fontSize: 13, lineHeight: 18, marginHorizontal: 16, marginBottom: 8 },
  bridgeSeverityText: { fontSize: 14, fontWeight: '700', marginTop: 10 },
  clearanceBanner: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    marginHorizontal: 16,
    marginTop: 12,
    borderRadius: 12,
    padding: 14,
  },
  clearanceBannerWarning: { backgroundColor: '#f59e0b' },
  clearanceBannerDanger: { backgroundColor: '#b91c1c' },
  clearanceBannerInfo: { backgroundColor: '#1e40af' },
  tallNote: { color: '#fcd34d', fontSize: 14, lineHeight: 20, marginBottom: 12 },
  openMapsBtnSecondary: { backgroundColor: '#3f3f46', marginTop: 12 },
  clearanceBannerTitle: { fontSize: 16, fontWeight: '800' },
  clearanceBannerText: { fontSize: 14, marginTop: 4, lineHeight: 19 },
  rerouteWarning: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#b91c1c',
    marginHorizontal: 16,
    marginTop: 12,
    borderRadius: 12,
    padding: 14,
  },
  rerouteIcon: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: 'rgba(255,255,255,0.2)',
    justifyContent: 'center',
    alignItems: 'center',
    marginRight: 12,
  },
  rerouteText: {
    flex: 1,
  },
  rerouteTitle: {
    color: '#fff',
    fontSize: 14,
    fontWeight: '800',
  },
  rerouteReason: {
    color: '#fecaca',
    fontSize: 12,
    marginTop: 2,
  },
  conditionSummary: {
    backgroundColor: '#27272a',
    marginHorizontal: 16,
    marginTop: 12,
    borderRadius: 10,
    padding: 12,
  },
  conditionSummaryText: {
    color: '#e4e4e7',
    fontSize: 13,
    textAlign: 'center',
  },
  tabs: {
    flexDirection: 'row',
    marginHorizontal: 16,
    marginTop: 12,
    backgroundColor: '#27272a',
    borderRadius: 10,
    padding: 4,
  },
  tab: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: 10,
    borderRadius: 8,
  },
  tabActive: {
    backgroundColor: '#3f3f46',
  },
  tabText: {
    color: '#6b7280',
    fontSize: 13,
    fontWeight: '600',
  },
  tabTextActive: {
    color: '#eab308',
  },
  tabBadge: {
    backgroundColor: '#ef4444',
    borderRadius: 10,
    minWidth: 18,
    height: 18,
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: 4,
  },
  tabBadgeText: {
    color: '#fff',
    fontSize: 10,
    fontWeight: '700',
  },
  content: {
    flex: 1,
    paddingHorizontal: 16,
    marginTop: 12,
  },
  sectionTitle: {
    color: '#fff',
    fontSize: 16,
    fontWeight: '700',
    marginBottom: 4,
  },
  sectionSubtitle: {
    color: '#6b7280',
    fontSize: 12,
    marginBottom: 12,
  },
  conditionsTab: {},
  truckerBox: {
    backgroundColor: '#422006',
    borderRadius: 12,
    padding: 14,
    marginBottom: 16,
    borderWidth: 1,
    borderColor: '#f59e0b',
  },
  truckerTitle: {
    color: '#fbbf24',
    fontSize: 14,
    fontWeight: '700',
    marginBottom: 8,
  },
  truckerWarning: {
    color: '#fde68a',
    fontSize: 12,
    marginBottom: 4,
  },
  conditionCard: {
    backgroundColor: '#27272a',
    borderRadius: 10,
    padding: 10,
    marginBottom: 8,
  },
  conditionCardExpanded: {
    borderWidth: 1,
    borderColor: '#fbbf24',
  },
  alertBadgeRow: {
    marginTop: 8,
    paddingTop: 8,
    borderTopWidth: 1,
    borderTopColor: '#3f3f46',
    paddingHorizontal: 4,
  },
  alertBadgeText: {
    color: '#fbbf24',
    fontSize: 12,
    fontWeight: '600',
  },
  conditionCardMain: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  expandIndicator: {
    padding: 4,
  },
  alertDetailBox: {
    marginTop: 12,
    padding: 12,
    backgroundColor: '#1f1f23',
    borderRadius: 8,
    borderLeftWidth: 3,
    borderLeftColor: '#fbbf24',
  },
  alertDetailHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginBottom: 8,
  },
  alertDetailTitle: {
    color: '#fbbf24',
    fontSize: 14,
    fontWeight: '700',
  },
  alertDetailDesc: {
    color: '#d4d4d8',
    fontSize: 13,
    lineHeight: 20,
  },
  alertDetailInstruction: {
    marginTop: 10,
    padding: 10,
    backgroundColor: '#27272a',
    borderRadius: 6,
  },
  alertDetailInstructionLabel: {
    color: '#22c55e',
    fontSize: 11,
    fontWeight: '700',
    marginBottom: 4,
  },
  alertDetailInstructionText: {
    color: '#a1a1aa',
    fontSize: 12,
    lineHeight: 18,
  },
  alertDetailExpires: {
    marginTop: 8,
    color: '#6b7280',
    fontSize: 11,
  },
  mileMarkerBox: {
    backgroundColor: '#3f3f46',
    borderRadius: 8,
    paddingVertical: 6,
    paddingHorizontal: 8,
    alignItems: 'center',
    minWidth: 50,
  },
  mileMarkerLabel: {
    color: '#6b7280',
    fontSize: 8,
    fontWeight: '700',
    letterSpacing: 1,
  },
  mileMarkerNumber: {
    color: '#fff',
    fontSize: 18,
    fontWeight: '800',
  },
  conditionBadge: {
    width: 50,
    alignItems: 'center',
    paddingVertical: 6,
    borderRadius: 8,
    marginRight: 12,
  },
  conditionIcon: {
    fontSize: 20,
  },
  conditionLabel: {
    color: '#fff',
    fontSize: 9,
    fontWeight: '700',
    marginTop: 2,
  },
  conditionInfo: {
    flex: 1,
  },
  conditionLocation: {
    color: '#fff',
    fontSize: 14,
    fontWeight: '600',
  },
  conditionDesc: {
    color: '#fbbf24',
    fontSize: 13,
    fontWeight: '600',
    marginTop: 2,
  },
  roadSurface: {
    color: '#a1a1aa',
    fontSize: 11,
    marginTop: 2,
    fontStyle: 'italic',
  },
  conditionWeather: {
    color: '#6b7280',
    fontSize: 10,
    marginTop: 4,
  },
  conditionMeta: {
    alignItems: 'flex-end',
  },
  conditionMiles: {
    color: '#60a5fa',
    fontSize: 12,
    fontWeight: '600',
  },
  directionsTab: {},
  openMapsBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#2563eb',
    borderRadius: 10,
    padding: 14,
    marginBottom: 16,
    gap: 8,
  },
  openMapsText: {
    color: '#fff',
    fontSize: 15,
    fontWeight: '700',
  },
  stepCard: {
    flexDirection: 'row',
    backgroundColor: '#27272a',
    borderRadius: 10,
    padding: 12,
    marginBottom: 8,
  },
  stepCardAlert: {
    borderLeftWidth: 3,
    borderLeftColor: '#ef4444',
  },
  stepIcon: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: '#3f3f46',
    justifyContent: 'center',
    alignItems: 'center',
    marginRight: 12,
  },
  stepContent: {
    flex: 1,
  },
  stepInstruction: {
    color: '#fff',
    fontSize: 14,
    fontWeight: '600',
  },
  stepRoad: {
    color: '#a1a1aa',
    fontSize: 12,
    marginTop: 2,
  },
  stepMeta: {
    flexDirection: 'row',
    alignItems: 'center',
    marginTop: 6,
    gap: 8,
  },
  stepDistance: {
    color: '#6b7280',
    fontSize: 11,
  },
  stepConditionBadge: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 4,
  },
  stepConditionText: {
    color: '#fff',
    fontSize: 10,
    fontWeight: '600',
  },
  stepTemp: {
    color: '#eab308',
    fontSize: 11,
    fontWeight: '600',
  },
  noDirections: {
    alignItems: 'center',
    paddingVertical: 40,
  },
  noDirectionsText: {
    color: '#6b7280',
    fontSize: 14,
    marginTop: 12,
  },
  alertsTab: {},
  // ── WeatherBug-style alert cards ────────────────────────────────────────
  wbTabHeader: {
    marginBottom: 12,
  },
  wbLoadingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginTop: 6,
  },
  wbLoadingText: {
    color: '#f59e0b',
    fontSize: 12,
  },
  wbCard: {
    borderRadius: 12,
    marginBottom: 12,
    overflow: 'hidden',
    backgroundColor: '#1e2433',
    borderWidth: 1,
    borderColor: '#374151',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 3 },
    shadowOpacity: 0.35,
    shadowRadius: 5,
    elevation: 4,
  },
  wbBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 14,
    paddingVertical: 13,
    gap: 12,
  },
  wbBannerTextCol: {
    flex: 1,
  },
  wbEventTitle: {
    color: '#fff',
    fontSize: 15,
    fontWeight: '800',
    letterSpacing: 0.4,
  },
  wbIssuedBy: {
    color: 'rgba(255,255,255,0.75)',
    fontSize: 11,
    marginTop: 3,
  },
  wbBody: {
    paddingHorizontal: 14,
    paddingTop: 10,
    paddingBottom: 10,
    gap: 7,
  },
  wbTimeRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 5,
  },
  wbTimeText: {
    color: '#d1d5db',
    fontSize: 11.5,
    flex: 1,
    lineHeight: 17,
  },
  wbAreaRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 5,
  },
  wbAreaText: {
    color: '#d1d5db',
    fontSize: 11.5,
    flex: 1,
    lineHeight: 17,
  },
  wbHeadline: {
    color: '#f9fafb',
    fontSize: 13,
    lineHeight: 19,
    marginTop: 4,
  },
  wbExpandedSection: {
    marginTop: 6,
    paddingTop: 10,
    borderTopWidth: 1,
    borderTopColor: '#374151',
  },
  wbSectionLabel: {
    color: '#fbbf24',
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 0.8,
    marginBottom: 5,
    textTransform: 'uppercase',
  },
  wbSectionText: {
    color: '#e5e7eb',
    fontSize: 12.5,
    lineHeight: 19,
  },
  wbActionRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 7,
    marginTop: 10,
    backgroundColor: 'rgba(34,197,94,0.1)',
    borderRadius: 8,
    padding: 10,
  },
  wbActionText: {
    color: '#bbf7d0',
    fontSize: 12,
    flex: 1,
    lineHeight: 18,
  },
  wbFooter: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    marginTop: 8,
    paddingTop: 8,
    borderTopWidth: 1,
    borderTopColor: '#374151',
  },
  wbFooterItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
  },
  wbFooterText: {
    color: '#6b7280',
    fontSize: 11,
  },
  wbLevelPill: {
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 12,
  },
  wbLevelPillText: {
    color: '#fff',
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 0.6,
  },
  noAlerts: {
    alignItems: 'center',
    paddingVertical: 40,
  },
  hazardSegmentsOnly: {
    alignItems: 'center',
    paddingVertical: 40,
    gap: 8,
  },
  hazardSegmentsTitle: {
    color: '#f59e0b',
    fontSize: 18,
    fontWeight: '700',
  },
  hazardSegmentsText: {
    color: '#fbbf24',
    fontSize: 14,
    textAlign: 'center',
    paddingHorizontal: 24,
  },
  noAlertsTitle: {
    color: '#22c55e',
    fontSize: 20,
    fontWeight: '700',
    marginTop: 12,
  },
  noAlertsText: {
    color: '#6b7280',
    fontSize: 14,
    marginTop: 4,
  },
  bottomPadding: {
    height: 100,
  },
  actionBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-around',
    backgroundColor: '#27272a',
    paddingVertical: 12,
    paddingHorizontal: 16,
    borderTopWidth: 1,
    borderTopColor: '#3f3f46',
  },
  actionBtn: {
    alignItems: 'center',
    padding: 8,
  },
  actionText: {
    color: '#a1a1aa',
    fontSize: 11,
    marginTop: 4,
  },
  navBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#2563eb',
    paddingVertical: 12,
    paddingHorizontal: 24,
    borderRadius: 25,
    gap: 8,
  },
  navText: {
    color: '#fff',
    fontSize: 14,
    fontWeight: '700',
  },
  // Radar Map styles
  radarBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#14532d',
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 16,
    marginRight: 8,
    gap: 4,
  },
  radarBtnText: {
    color: '#22c55e',
    fontSize: 12,
    fontWeight: '600',
  },
  radarModalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0, 0, 0, 0.9)',
  },
  radarModalContent: {
    flex: 1,
    backgroundColor: '#18181b',
  },
  radarHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    padding: 16,
    backgroundColor: '#27272a',
    borderBottomWidth: 1,
    borderBottomColor: '#3f3f46',
  },
  radarHeaderLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  radarTitle: {
    color: '#fff',
    fontSize: 18,
    fontWeight: '700',
  },
  radarWebView: {
    flex: 1,
  },
  // Compare Routes styles
  compareMapWrapFull: {
    flex: 1,
  },
  compareCaveatText: {
    color: '#a1a1aa',
    fontSize: 11,
    textAlign: 'center',
    marginHorizontal: 24,
    paddingTop: 8,
    paddingBottom: 4,
    backgroundColor: '#18181b',
  },
  // Chat styles
  chatFab: {
    position: 'absolute',
    right: 20,
    bottom: 100,
    width: 56,
    height: 56,
    borderRadius: 28,
    backgroundColor: '#eab308',
    justifyContent: 'center',
    alignItems: 'center',
    elevation: 5,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.3,
    shadowRadius: 4,
  },
  chatModalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0, 0, 0, 0.7)',
    justifyContent: 'flex-end',
  },
  chatModalContent: {
    backgroundColor: '#1f1f23',
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    height: '75%',
    paddingBottom: 20,
  },
  chatHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    padding: 16,
    borderBottomWidth: 1,
    borderBottomColor: '#3f3f46',
  },
  chatHeaderLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  chatTitle: {
    color: '#fff',
    fontSize: 18,
    fontWeight: '700',
  },
  chatMessages: {
    flex: 1,
    padding: 16,
  },
  chatWelcome: {
    alignItems: 'center',
    paddingVertical: 30,
  },
  chatWelcomeText: {
    color: '#fff',
    fontSize: 18,
    fontWeight: '600',
  },
  chatWelcomeSubtext: {
    color: '#6b7280',
    fontSize: 14,
    marginTop: 8,
    textAlign: 'center',
  },
  chatBubble: {
    maxWidth: '85%',
    padding: 12,
    borderRadius: 16,
    marginBottom: 10,
  },
  userBubble: {
    backgroundColor: '#2563eb',
    alignSelf: 'flex-end',
    borderBottomRightRadius: 4,
  },
  aiBubble: {
    backgroundColor: '#3f3f46',
    alignSelf: 'flex-start',
    borderBottomLeftRadius: 4,
  },
  chatBubbleText: {
    color: '#fff',
    fontSize: 14,
    lineHeight: 20,
  },
  chatTyping: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    padding: 8,
  },
  chatTypingText: {
    color: '#6b7280',
    fontSize: 12,
  },
  chatSuggestions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    padding: 12,
    gap: 8,
    borderTopWidth: 1,
    borderTopColor: '#3f3f46',
  },
  chatSuggestionBtn: {
    backgroundColor: '#27272a',
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: '#3f3f46',
  },
  chatSuggestionText: {
    color: '#a1a1aa',
    fontSize: 12,
  },
  listeningIndicator: {
    alignItems: 'center',
    paddingVertical: 8,
  },
  listeningText: {
    color: '#fecaca',
    fontSize: 14,
    fontWeight: '600',
  },
  chatInputRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 12,
    paddingTop: 8,
    gap: 10,
  },
  chatInput: {
    flex: 1,
    backgroundColor: '#27272a',
    borderRadius: 24,
    paddingHorizontal: 16,
    paddingVertical: 12,
    color: '#fff',
    fontSize: 14,
    borderWidth: 1,
    borderColor: '#3f3f46',
  },
  chatSendBtn: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: '#eab308',
    justifyContent: 'center',
    alignItems: 'center',
  },
  chatSendBtnDisabled: {
    backgroundColor: '#3f3f46',
  },
  micBtn: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: '#3f3f46',
    justifyContent: 'center',
    alignItems: 'center',
  },
  micBtnActive: {
    backgroundColor: '#7f1d1d',
  },
  // Features Row Styles
  proFeaturesRow: {
    flexDirection: 'row',
    gap: 12,
    paddingHorizontal: 16,
    marginTop: 12,
    marginBottom: 8,
  },
  // Android-only compacting (smaller tap-safe padding/icon/font) to fix "Boondockers" wrapping
  // awkwardly on narrower Android widths and to use vertical space more efficiently — iOS keeps
  // the original proFeaturesRow/proFeatureCard/proFeatureIcon/proFeatureTitle values untouched.
  proFeaturesRowAndroid: {
    gap: 8,
    marginTop: 8,
    marginBottom: 6,
  },
  proFeatureCard: {
    flex: 1,
    backgroundColor: '#1a1a1a',
    borderRadius: 12,
    padding: 12,
    alignItems: 'center',
    borderWidth: 1,
    borderColor: '#27272a',
  },
  proFeatureCardAndroid: {
    padding: 8,
  },
  proFeatureIcon: {
    width: 40,
    height: 40,
    borderRadius: 20,
    justifyContent: 'center',
    alignItems: 'center',
    marginBottom: 8,
  },
  proFeatureIconAndroid: {
    width: 32,
    height: 32,
    borderRadius: 16,
    marginBottom: 6,
  },
  proFeatureTitle: {
    color: '#fff',
    fontSize: 13,
    fontWeight: '600',
    textAlign: 'center',
  },
  proFeatureTitleAndroid: {
    // 12 (down just 1pt from the original 13, not the overly-conservative 11 tried first) is
    // the largest size that keeps "Boondockers" — the longest single word among the three
    // labels — comfortably on one line given the reduced card padding/gap above; "Tractor
    // Trailer"/"How To Use" never needed shrinking at all, so this stays as close to the
    // original size as the actual constraint (Boondockers) requires, not shrunk further.
    fontSize: 12,
    lineHeight: 15,
  },
  // Bridge Height Hazards Tab Styles
  bridgesTab: {},
  bridgeCard: {
    backgroundColor: '#422006',
    borderRadius: 12,
    padding: 16,
    marginBottom: 12,
    borderWidth: 1,
    borderColor: '#f59e0b',
  },
  bridgeHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 12,
  },
  bridgeIconBox: {
    width: 48,
    height: 48,
    borderRadius: 24,
    backgroundColor: 'rgba(245, 158, 11, 0.2)',
    justifyContent: 'center',
    alignItems: 'center',
    marginRight: 12,
  },
  bridgeInfo: {
    flex: 1,
  },
  bridgeName: {
    color: '#fff',
    fontSize: 16,
    fontWeight: '700',
  },
  bridgeDistance: {
    color: '#fbbf24',
    fontSize: 13,
    marginTop: 2,
  },
  bridgeClearanceRow: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: 'rgba(0,0,0,0.3)',
    borderRadius: 10,
    padding: 12,
    marginBottom: 12,
  },
  clearanceBox: {
    flex: 1,
    alignItems: 'center',
  },
  clearanceLabel: {
    color: '#9ca3af',
    fontSize: 10,
    fontWeight: '600',
    letterSpacing: 0.5,
    marginBottom: 4,
  },
  clearanceValue: {
    color: '#fbbf24',
    fontSize: 24,
    fontWeight: '800',
  },
  clearanceValueDanger: {
    color: '#ef4444',
    fontSize: 24,
    fontWeight: '800',
  },
  clearanceDivider: {
    width: 1,
    height: 40,
    backgroundColor: '#3f3f46',
  },
  bridgeWarning: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
    backgroundColor: '#7f1d1d',
    borderRadius: 8,
    padding: 12,
  },
  bridgeWarningText: {
    color: '#fecaca',
    fontSize: 13,
    flex: 1,
    lineHeight: 18,
  },
  noBridgeAlerts: {
    alignItems: 'center',
    paddingVertical: 40,
    backgroundColor: '#27272a',
    borderRadius: 12,
  },
  noBridgeTitle: {
    color: '#22c55e',
    fontSize: 20,
    fontWeight: '700',
    marginTop: 12,
  },
  noBridgeText: {
    color: '#6b7280',
    fontSize: 14,
    marginTop: 8,
    textAlign: 'center',
    paddingHorizontal: 20,
    lineHeight: 20,
  },
  bridgeDisclaimer: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
    backgroundColor: '#1c1917',
    borderRadius: 8,
    padding: 12,
    marginTop: 8,
  },
  bridgeDisclaimerText: {
    color: '#6b7280',
    fontSize: 12,
    flex: 1,
    lineHeight: 16,
  },
  // ── Truck Operational Alerts (Bridge Alerts tab) ─────────────────────────
  truckOpsSection: {
    backgroundColor: '#1c1917',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#44403c',
    padding: 14,
    marginBottom: 12,
  },
  truckOpsSectionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginBottom: 10,
  },
  truckOpsSectionTitle: {
    color: '#fbbf24',
    fontSize: 14,
    fontWeight: '700',
    flex: 1,
    letterSpacing: 0.3,
  },
  truckOpsBadge: {
    backgroundColor: '#f59e0b',
    borderRadius: 10,
    minWidth: 20,
    height: 20,
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: 5,
  },
  truckOpsBadgeText: {
    color: '#000',
    fontSize: 11,
    fontWeight: '800',
  },
  truckOpsRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
    paddingVertical: 5,
    borderTopWidth: 1,
    borderTopColor: '#292524',
  },
  truckOpsText: {
    color: '#e5e7eb',
    fontSize: 13,
    flex: 1,
    lineHeight: 18,
  },
});
