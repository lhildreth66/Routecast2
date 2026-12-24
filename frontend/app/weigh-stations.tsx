import { californiaStations } from '../lib/android/caltrans';
import DirectoryLinks from '../lib/android/DirectoryLinks';
import Facility from '../lib/android/Facility';
import { Platform } from 'react-native';
import { within, stationName } from '../lib/android/truck';
import React, { useState, useRef } from 'react';
import { View, Text, StyleSheet, TouchableOpacity, TextInput, ActivityIndicator, ScrollView, Alert, Linking, RefreshControl } from 'react-native';
import axios from 'axios';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useRouter } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { API_BASE, buildUrl } from '../lib/apiConfig';
import InfoBanner from '../lib/components/InfoBanner';
import { useLocationSearch } from '../lib/useLocationSearch';
import LocationSearchBox from '../lib/components/LocationSearchBox';
import { useDirections } from '../lib/android/directions';

interface WeighStation {
  name: string;
  highway?: string;
  distance_miles: number;
  latitude: number;
  longitude: number;
  direction?: string;
  status: string;
  bypass_available: boolean;
  phone?: string;
  officialSource?: 'Caltrans';
}

function validStation(p: unknown): p is WeighStation {
  if (!p || typeof p !== 'object') return false;
  const x = p as WeighStation;
  return typeof x.name === 'string' && x.name.trim().length > 0 &&
    Number.isFinite(x.latitude) && Math.abs(x.latitude) <= 90 &&
    Number.isFinite(x.longitude) && Math.abs(x.longitude) <= 180 &&
    Number.isFinite(x.distance_miles) && x.distance_miles >= 0 &&
    (x.highway == null || typeof x.highway === 'string') &&
    (x.direction == null || typeof x.direction === 'string') &&
    (x.phone == null || typeof x.phone === 'string');
}

const android = Platform.OS === 'android';
export default function WeighStationsScreen() {
  const router = useRouter();

  // ── Location (manual search + explicit GPS only) ────────────────────
  const {
    lat: latitude, lon: longitude,
    locationLabel, locationLoading,
    locationQuery, suggestions, showSuggestions,
    handleLocationQueryChange, selectSuggestion,
    clearManualLocation, triggerGps, setShowSuggestions,
  } = useLocationSearch('weighStationsLoc');

  const [searchRadius, setSearchRadius] = useState('5');
  const [customRadius, setCustomRadius] = useState(false);
  const isCaliforniaSearch = Number(latitude) >= 32 && Number(latitude) <= 42.1 && Number(longitude) >= -124.6 && Number(longitude) <= -114;
  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [stations, setStations] = useState<WeighStation[]>([]);
  const [error, setError] = useState<string>('');
  const [expandedStations, setExpandedStations] = useState(new Set<number>());



  const refreshLocation = async () => {
    await triggerGps();
  };

  const [inventory,setInventory] = useState(false);
  const searchSequence = useRef(0);
  const currentSearch = useRef('');
  const searchKey = JSON.stringify([latitude, longitude, searchRadius]);
  currentSearch.current = searchKey;
  const [resultKey, setResultKey] = useState('');

  const checkCalifornia = () => {
    searchSequence.current++;
    setLoading(false);
    setResultKey(searchKey);
    setInventory(true);
    setExpandedStations(new Set());
    setStations([]);
    if (!latitude || !longitude || !/^\d+$/.test(searchRadius) || !Number.isSafeInteger(+searchRadius) || +searchRadius < 1 || +searchRadius > 100) {
      setError('Select a location and enter a radius between 1 and 100 miles.');
      return;
    }
    const points: WeighStation[] = californiaStations(+latitude,+longitude,+searchRadius).map(p=>({...p,officialSource:'Caltrans'}));
    setStations(points);
    setError(points.length ? '' : 'No California inventory points in this radius. Other states are not included.');
  };

  const searchStations = async () => {
    const sequence = ++searchSequence.current;
    const isCurrent = () => !android || (sequence === searchSequence.current && searchKey === currentSearch.current);
    if (android) {
      setLoading(false);
      setResultKey(searchKey);
      setInventory(false);
      setStations([]);
      setExpandedStations(new Set());
    }
    const parsedLat = android ? (latitude.trim() ? Number(latitude) : NaN) : parseFloat(latitude);
    const parsedLon = android ? (longitude.trim() ? Number(longitude) : NaN) : parseFloat(longitude);
    if (isNaN(parsedLat) || isNaN(parsedLon) || (android && (Math.abs(parsedLat) > 90 || Math.abs(parsedLon) > 180))) {
      setError('Please enter a location or tap "Use My Location" before searching.');
      return;
    }
    if (android && (!/^\d+$/.test(searchRadius) || +searchRadius<1 || +searchRadius>100 || !Number.isSafeInteger(+searchRadius))) {
      setError('Enter a search radius between 1 and 100 miles.');
      return;
    }
    setLoading(true);
    setStations([]);
    setError('');
    try {
      const resp = await axios.post(buildUrl('weigh-stations/search'), {
        latitude: parsedLat,
        longitude: parsedLon,
        radius_miles: parseInt(searchRadius, 10),
      }, {
        timeout: 65000,
      });
      if (!isCurrent()) return;
      if (android && (!Array.isArray(resp.data?.stations) || !resp.data.stations.every(validStation))) throw new Error('Invalid station response');
      const list:WeighStation[] = android ? resp.data.stations.map((p: WeighStation) => ({...p, officialSource: undefined})) : (resp.data.stations || []);
      const official: WeighStation[] = android ? californiaStations(parsedLat,parsedLon,+searchRadius).map(p=>({...p,officialSource:'Caltrans'})) : [];
      const results = android ? within(list,+searchRadius).filter(q =>
        !official.some(p => q.name.trim().toLowerCase() === p.name.trim().toLowerCase() &&
          q.latitude === p.latitude && q.longitude === p.longitude &&
          q.direction === p.direction)
      ).concat(official).sort((a,b)=>a.distance_miles-b.distance_miles) : list;
      setStations(results);
      if (results.length === 0) {
        setError(android ? 'No matching stations returned. Coverage is incomplete.' : 'No weigh stations found in this area. Try increasing the search radius.');
      }
    } catch (err: any) {
      if (!isCurrent()) return;
      console.error('Weigh stations search error:', err);
      const official: WeighStation[] = android ? californiaStations(parsedLat,parsedLon,+searchRadius).map(p=>({...p,officialSource:'Caltrans'})) : [];
      if (official.length) {
        setStations(official);
        setError('Online search unavailable. Showing California offline inventory only. Tap Find Weigh Stations to retry online.');
      } else {
        const detail = err?.response?.data?.detail;
        setError((android ? (typeof detail === 'string' ? detail : '') : detail) || 'Failed to find weigh stations. Tap to retry.');
      }
    } finally {
      if (!android || sequence === searchSequence.current) setLoading(false);
    }
  };

  const onRefresh = async () => {
    setRefreshing(true);
    if (android && inventory) checkCalifornia();
    else await searchStations();
    setRefreshing(false);
  };

  const toggleStationExpand = (index: number) => {
    const newExpanded = new Set(expandedStations);
    if (newExpanded.has(index)) {
      newExpanded.delete(index);
    } else {
      newExpanded.add(index);
    }
    setExpandedStations(newExpanded);
  };

  const openDirections = useDirections();
  const openInMaps = (station: WeighStation) => {
    openDirections(station.latitude, station.longitude);
  };

  const callPhone = (phone: string) => {
    Linking.openURL(`tel:${phone}`);
  };

  const getStatusColor = (status: string) => {
    switch (status) {
      case 'open': return '#22c55e';
      case 'closed': return '#ef4444';
      default: return '#6b7280';
    }
  };

  return (
    <SafeAreaView style={styles.container} edges={android ? ['top','bottom'] : ['top']}>
      <ScrollView
        contentContainerStyle={styles.scrollContent}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor="#8b5cf6" />}
      >
        <View style={styles.header}>
          <TouchableOpacity onPress={() => router.back()} style={styles.backButton}>
            <Ionicons name="arrow-back" size={24} color="#fff" />
          </TouchableOpacity>
          <Text style={styles.title}>⚖️ Weigh Stations</Text>
          <Text style={styles.subtitle}>Find weigh stations along highways</Text>
        </View>

        <View style={styles.formContainer}>
          <LocationSearchBox
            lat={latitude}
            lon={longitude}
            locationLabel={locationLabel}
            locationLoading={locationLoading}
            locationQuery={locationQuery}
            suggestions={suggestions}
            showSuggestions={showSuggestions}
            handleLocationQueryChange={handleLocationQueryChange}
            selectSuggestion={selectSuggestion}
            clearManualLocation={clearManualLocation}
            triggerGps={triggerGps}
            setShowSuggestions={setShowSuggestions}
            accentColor="#8b5cf6"
          />

          <View style={styles.inputRow}>
            <Text style={styles.label}>Search Radius (miles)</Text>
            <View style={styles.radiusChoices}>
              {['5', '10', '25', '50', '100'].map((miles) => (
                <TouchableOpacity
                  key={miles}
                  accessibilityRole="button"
                  accessibilityState={{ selected: !customRadius && searchRadius === miles }}
                  onPress={() => { setCustomRadius(false); setSearchRadius(miles); }}
                  style={[styles.radiusChoice, !customRadius && searchRadius === miles && styles.radiusChoiceSelected]}
                >
                  <Text style={[styles.radiusChoiceText, !customRadius && searchRadius === miles && styles.radiusChoiceTextSelected]}>{miles} mi</Text>
                </TouchableOpacity>
              ))}
              <TouchableOpacity
                accessibilityRole="button"
                accessibilityState={{ selected: customRadius }}
                onPress={() => { setCustomRadius(true); setSearchRadius(''); }}
                style={[styles.radiusChoice, customRadius && styles.radiusChoiceSelected]}
              >
                <Text style={[styles.radiusChoiceText, customRadius && styles.radiusChoiceTextSelected]}>Custom</Text>
              </TouchableOpacity>
            </View>
            {customRadius && (
              <TextInput
                accessibilityLabel="Custom search radius in miles, 1 to 100"
                value={searchRadius}
                onChangeText={setSearchRadius}
                keyboardType="number-pad"
                style={styles.input}
                placeholder="Enter 1–100 miles"
                placeholderTextColor="#9ca3af"
                maxLength={3}
              />
            )}
          </View>

          <TouchableOpacity
            onPress={searchStations}
            style={[styles.searchButton, loading && styles.buttonDisabled]}
            disabled={loading}
          >
            {loading ? (
              <ActivityIndicator size="small" color="#fff" />
            ) : (
              <>
                <Ionicons name="search" size={20} color="#fff" />
                <Text style={styles.searchButtonText}>Find Weigh Stations</Text>
              </>
            )}
          </TouchableOpacity>

          {android && isCaliforniaSearch && <>
            <TouchableOpacity style={styles.searchButton} disabled={loading} onPress={checkCalifornia}>
              <Text style={styles.searchButtonText}>Check California inventory offline</Text>
            </TouchableOpacity>
            <Text style={[styles.infoText,{flex:0}]}>California only · 53 Caltrans points dated Dec 14, 2026. Distances are straight-line estimates. Live status is unknown.</Text>
            <TouchableOpacity accessibilityRole="link" onPress={()=>Linking.openURL('https://publish.data.ca.gov/dataset/commercial-vehicle-enforcement-facilities').catch(()=>Alert.alert('Could not open Caltrans data'))}>
              <Text style={{color:'#67e8f9',paddingVertical:8}}>Caltrans · Commercial Vehicle Enforcement Facilities · adapted under CC Attribution ↗</Text>
            </TouchableOpacity>
            <DirectoryLinks kind="weigh"/>
          </>}
          <InfoBanner
            message={android && inventory ? 'This inventory does not confirm station activity or authorize bypass. Follow posted instructions. Standard maps do not provide commercial truck routing.' : android ? 'Partial directory: showing only returned stations within your selected straight-line radius (1–100 miles). Search coverage may be incomplete, especially beyond 31 miles. Live status and bypass eligibility are unknown. Follow posted instructions. Directions use standard maps without truck routing.' : 'ℹ️ To keep subscription costs low, we use free mapping data. Some locations may show as "Store" or generic names. When you tap "Directions" and open in Google Maps, the full business name will appear at your destination.'}
            style={{ marginTop: 12, marginBottom: 8 }}
          />

          {error && (!android || resultKey === searchKey) ? (
            <TouchableOpacity style={styles.errorBox} onPress={android && inventory ? checkCalifornia : searchStations}>
              <Ionicons name="alert-circle" size={20} color="#ef4444" />
              <Text style={styles.errorText}>{error}</Text>
            </TouchableOpacity>
          ) : null}
        </View>

        {stations.length > 0 && (!android || resultKey === searchKey) && (
          <View style={styles.resultsContainer}>
            <Text style={styles.resultsTitle}>{android && inventory ? 'Caltrans · ' : ''}Found {stations.length} Weigh Station{stations.length !== 1 ? 's' : ''}</Text>
            
            {stations.map((station, index) => {
              const isExpanded = expandedStations.has(index);
              const statusColor = getStatusColor(android ? 'unknown' : station.status);
              
              return (
                <TouchableOpacity
                  key={android ? JSON.stringify([station.name, station.latitude, station.longitude, station.direction, index]) : index}
                  style={[styles.stationCard, { borderLeftColor: statusColor }]}
                  onPress={() => toggleStationExpand(index)}
                  activeOpacity={0.8}
                >
                  <View style={styles.stationHeader}>
                    <View style={styles.stationHeaderLeft}>
                      <Text style={styles.stationName}>{android ? stationName(station) : station.name}</Text>
                      <View style={styles.badgeRow}>
                        <View style={[styles.statusBadge, { backgroundColor: statusColor }]}>
                          <Text style={styles.statusBadgeText}>{android ? 'LIVE STATUS UNKNOWN' : station.status.toUpperCase()}</Text>
                        </View>
                        {!android && station.bypass_available && (
                          <View style={styles.bypassBadge}>
                            <Text style={styles.bypassBadgeText}>BYPASS OK</Text>
                          </View>
                        )}
                      </View>
                    </View>
                    <Ionicons name={isExpanded ? "chevron-up" : "chevron-down"} size={24} color="#9ca3af" />
                  </View>

                  <View style={styles.stationQuickInfo}>
                    <View style={styles.quickInfoItem}>
                      <Ionicons name="navigate" size={16} color="#06b6d4" />
                      <Text style={styles.quickInfoText}>{station.distance_miles.toFixed(1)} mi</Text>
                    </View>
                    {!android && station.direction && (
                      <View style={styles.quickInfoItem}>
                        <Ionicons name="compass" size={16} color="#a1a1aa" />
                        <Text style={styles.quickInfoText}>{station.direction}</Text>
                      </View>
                    )}
                  </View>

                  {isExpanded && (
                    <View style={styles.stationDetails}>
                      {android && !station.officialSource && <Facility place={station} kind="weigh"/>}
                      {android && station.officialSource && <Text style={styles.infoText}>Source: Caltrans official inventory · December 14, 2026</Text>}
                      <View style={styles.infoBox}>
                        <Ionicons name="information-circle" size={20} color="#3b82f6" />
                        <Text style={styles.infoText}>
                          {android || station.status === 'unknown'
                            ? 'Real-time status not available. Call ahead to confirm hours.'
                            : station.bypass_available
                            ? 'PrePass or similar bypass service available. Check eligibility.'
                            : 'All commercial vehicles must stop when open.'}
                        </Text>
                      </View>

                      <View style={styles.actionButtons}>
                        <TouchableOpacity style={styles.actionButton} onPress={() => openInMaps(station)}>
                          <Ionicons name="navigate" size={20} color="#fff" />
                          <Text style={styles.actionButtonText}>Directions</Text>
                        </TouchableOpacity>
                        {station.phone && (
                          <TouchableOpacity style={styles.actionButton} onPress={() => callPhone(station.phone!)}>
                            <Ionicons name="call" size={20} color="#fff" />
                            <Text style={styles.actionButtonText}>Call</Text>
                          </TouchableOpacity>
                        )}
                      </View>
                    </View>
                  )}
                </TouchableOpacity>
              );
            })}
          </View>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#0a0a0a',
  },
  scrollContent: {
    paddingBottom: 40,
  },
  header: {
    backgroundColor: '#1a1a1a',
    paddingHorizontal: 20,
    paddingTop: 12,
    paddingBottom: 24,
    borderBottomWidth: 1,
    borderBottomColor: '#27272a',
  },
  backButton: {
    marginBottom: 16,
  },
  title: {
    fontSize: 28,
    fontWeight: 'bold',
    color: '#fff',
    marginBottom: 8,
  },
  subtitle: {
    fontSize: 14,
    color: '#a1a1aa',
  },
  formContainer: {
    padding: 20,
    backgroundColor: '#1a1a1a',
    margin: 16,
    borderRadius: 12,
  },
  locationBox: {
    backgroundColor: '#1f1f23',
    borderRadius: 12,
    padding: 14,
    marginBottom: 16,
    borderWidth: 1,
    borderColor: '#8b5cf620',
  },
  locationBoxHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 8,
    gap: 8,
  },
  locationBoxLabel: {
    color: '#9ca3af',
    fontSize: 13,
    fontWeight: '500',
    flex: 1,
  },
  refreshLocationBtn: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: '#8b5cf615',
    justifyContent: 'center',
    alignItems: 'center',
  },
  locationBoxCoords: {
    color: '#8b5cf6',
    fontSize: 15,
    fontWeight: '600',
    fontFamily: 'monospace',
  },
  locationButton: {
    backgroundColor: '#8b5cf6',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 14,
    borderRadius: 10,
    marginBottom: 20,
    gap: 8,
  },
  locationButtonText: {
    color: '#fff',
    fontSize: 15,
    fontWeight: '600',
  },
  inputRow: {
    marginBottom: 16,
  },
  label: {
    color: '#d4d4d8',
    fontSize: 13,
    fontWeight: '600',
    marginBottom: 8,
  },
  input: {
    backgroundColor: '#27272a',
    color: '#fff',
    padding: 12,
    borderRadius: 8,
    fontSize: 15,
  },
  radiusChoices: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    marginBottom: 10,
  },
  radiusChoice: {
    borderWidth: 1,
    borderColor: '#52525b',
    backgroundColor: '#27272a',
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    minWidth: 64,
    alignItems: 'center',
  },
  radiusChoiceSelected: {
    borderColor: '#60a5fa',
    backgroundColor: '#1d4ed8',
  },
  radiusChoiceText: {
    color: '#e4e4e7',
    fontSize: 14,
    fontWeight: '600',
  },
  radiusChoiceTextSelected: {
    color: '#fff',
    fontWeight: '700',
  },
  searchButton: {
    backgroundColor: '#3b82f6',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 14,
    borderRadius: 10,
    gap: 8,
  },
  buttonDisabled: {
    opacity: 0.5,
  },
  searchButtonText: {
    color: '#fff',
    fontSize: 15,
    fontWeight: '700',
  },
  errorBox: {
    backgroundColor: '#422006',
    padding: 12,
    borderRadius: 8,
    marginTop: 12,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  errorText: {
    color: '#f59e0b',
    fontSize: 13,
    flex: 1,
  },
  resultsContainer: {
    padding: 16,
  },
  resultsTitle: {
    fontSize: 18,
    fontWeight: '700',
    color: '#fff',
    marginBottom: 16,
  },
  stationCard: {
    backgroundColor: '#1a1a1a',
    borderRadius: 12,
    padding: 16,
    marginBottom: 12,
    borderLeftWidth: 4,
  },
  stationHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    marginBottom: 12,
  },
  stationHeaderLeft: {
    flex: 1,
  },
  stationName: {
    fontSize: 18,
    fontWeight: '700',
    color: '#fff',
    marginBottom: 8,
  },
  badgeRow: {
    flexDirection: 'row',
    gap: 8,
  },
  statusBadge: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 6,
  },
  statusBadgeText: {
    color: '#fff',
    fontSize: 11,
    fontWeight: '700',
  },
  bypassBadge: {
    backgroundColor: '#22c55e',
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 6,
  },
  bypassBadgeText: {
    color: '#fff',
    fontSize: 11,
    fontWeight: '700',
  },
  stationQuickInfo: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 16,
  },
  quickInfoItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  quickInfoText: {
    color: '#a1a1aa',
    fontSize: 13,
  },
  stationDetails: {
    marginTop: 16,
    paddingTop: 16,
    borderTopWidth: 1,
    borderTopColor: '#27272a',
  },
  infoBox: {
    backgroundColor: '#1e3a8a',
    padding: 12,
    borderRadius: 8,
    flexDirection: 'row',
    gap: 10,
    marginBottom: 12,
  },
  infoText: {
    color: '#93c5fd',
    fontSize: 13,
    flex: 1,
    lineHeight: 18,
  },
  actionButtons: {
    flexDirection: 'row',
    gap: 8,
  },
  actionButton: {
    flex: 1,
    backgroundColor: '#27272a',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 12,
    borderRadius: 8,
    gap: 6,
  },
  actionButtonText: {
    color: '#fff',
    fontSize: 13,
    fontWeight: '600',
  },
});
