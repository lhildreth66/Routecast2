import React, { useState } from 'react';
import { View, Text, StyleSheet, TouchableOpacity, TextInput, ActivityIndicator, ScrollView, Alert, Linking, RefreshControl } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useRouter } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import axios from 'axios';
import { buildUrl } from '../lib/apiConfig';
import InfoBanner from '../lib/components/InfoBanner';
import { useLocationSearch } from '../lib/useLocationSearch';
import LocationSearchBox from '../lib/components/LocationSearchBox';
import { useDirections } from '../lib/android/directions';

interface OvernightSpot {
  name: string;
  category: string;
  label: string;
  distance_miles: number;
  latitude: number;
  longitude: number;
  address?: string;
  phone?: string;
  website?: string;
  hours?: string;
  notes?: string;
}

function groupSpots(items: OvernightSpot[]) {
  const buckets: { [label: string]: OvernightSpot[] } = {};
  items.forEach((spot) => {
    const bucketStart = Math.max(0, Math.floor(spot.distance_miles / 10) * 10);
    const label = bucketStart === 0 ? 'Within 10 miles' : `${bucketStart}-${bucketStart + 10} miles`;
    if (!buckets[label]) buckets[label] = [];
    buckets[label].push(spot);
  });
  return Object.entries(buckets).map(([label, group]) => ({ label, items: group }));
}

export default function WalmartParkingScreen() {
  const router = useRouter();

  // ── Location (manual search + explicit GPS only) ────────────────────
  const {
    lat: latitude, lon: longitude,
    locationLabel, locationLoading,
    locationQuery, suggestions, showSuggestions,
    handleLocationQueryChange, selectSuggestion,
    clearManualLocation, triggerGps, setShowSuggestions,
  } = useLocationSearch('walmartParkingLoc');

  const [searchRadius, setSearchRadius] = useState('75');
  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [spots, setSpots] = useState<OvernightSpot[]>([]);
  const [error, setError] = useState('');
  const [overpassUnavailable, setOverpassUnavailable] = useState(false);


  const useCurrentLocation = async () => {
    await triggerGps();
  };

  const searchWalmart = async () => {
    const parsedLat = parseFloat(latitude);
    const parsedLon = parseFloat(longitude);
    if (isNaN(parsedLat) || isNaN(parsedLon)) {
      setError('Please enter a location or tap "Use My Location" before searching.');
      return;
    }

    const startedAt = Date.now();
    const controller = new AbortController();
    // Guard against a stuck request that would leave the spinner active forever
    const timeoutId = setTimeout(() => {
      console.log('[walmart] aborting request after 15s without response');
      controller.abort();
    }, 15000);

    console.log('[walmart] starting search', {
      latitude,
      longitude,
      searchRadius,
      url: buildUrl('walmart-parking/search'),
    });

    setLoading(true);
    setSpots([]);
    setError('');
    setOverpassUnavailable(false);

    try {
      const resp = await axios.post(
        buildUrl('walmart-parking/search'),
        {
          latitude: parsedLat,
          longitude: parsedLon,
          radius_miles: parseInt(searchRadius, 10),
        },
        { signal: controller.signal }
      );

      const data = resp.data || {};
      const results = (data.spots || data.results || []) as OvernightSpot[];
      console.log('[walmart] response received', {
        status: resp.status,
        durationMs: Date.now() - startedAt,
        count: results.length,
        source: data.source,
      });

      setSpots(results);
      setOverpassUnavailable(data.source === 'overpass_unavailable');

      if (results.length === 0 && data.source === 'overpass_unavailable') {
        // Soft warning banner instead of error when Overpass is down
        setError('');
      } else if (results.length === 0) {
        setError('No Walmart stores with overnight parking found nearby. Try increasing the search radius.');
      }
    } catch (err: any) {
      const durationMs = Date.now() - startedAt;
      const isAbort = err?.name === 'CanceledError' || err?.code === 'ERR_CANCELED';
      console.error('[walmart] search error', { err, durationMs, aborted: isAbort });

      if (isAbort) {
        setError('Walmart search is taking too long. Please try again or check your connection.');
      } else {
        setError(err?.response?.data?.detail || err?.message || 'Failed to find Walmart overnight parking. Tap to retry.');
      }
    } finally {
      clearTimeout(timeoutId);
      setLoading(false);
    }
  };

  const onRefresh = async () => {
    setRefreshing(true);
    await searchWalmart();
    setRefreshing(false);
  };

  const openDirections = useDirections();
  const openInMaps = (spot: OvernightSpot) => {
    openDirections(spot.latitude, spot.longitude);
  };

  return (
    <SafeAreaView style={styles.container}>
      <TouchableOpacity onPress={() => router.back()} style={styles.backButton}>
        <Ionicons name="arrow-back" size={24} color="#fff" />
        <Text style={styles.backText}>Back</Text>
      </TouchableOpacity>

      <ScrollView style={styles.content} refreshControl={
        <RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor="#22c55e" colors={["#22c55e"]} />
      }>
        <View style={styles.card}>
          <Text style={styles.title}>🛒 Walmart Overnight Parking</Text>
          <Text style={styles.subtitle}>Free overnight RV stays welcome</Text>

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
            accentColor="#0ea5e9"
          />

          <View style={styles.inputRow}>
            <Text style={styles.label}>Search Radius (miles)</Text>
            <TextInput
              value={searchRadius}
              onChangeText={setSearchRadius}
              keyboardType="numeric"
              style={styles.input}
              placeholder="e.g., 75"
              placeholderTextColor="#9ca3af"
            />
          </View>

          <TouchableOpacity onPress={searchWalmart} style={[styles.calculateButton, loading && styles.buttonDisabled]} disabled={loading}>
            {loading ? (
              <ActivityIndicator size="small" color="#fff" />
            ) : (
              <>
                <Ionicons name="search" size={20} color="#fff" />
                <Text style={styles.calculateButtonText}>Find Walmart Overnight</Text>
              </>
            )}
          </TouchableOpacity>

          <InfoBanner
            message={'ℹ️ To keep subscription costs low, we use free mapping data. Some locations may show as "Store" or generic names. When you tap "Directions" and open in Google Maps, the full business name will appear at your destination.'}
            style={{ marginTop: 12, marginBottom: 8 }}
          />
          {overpassUnavailable ? (
            <InfoBanner
              message={'Overpass data is temporarily unavailable. Results may be limited—please try again in a few minutes.'}
              style={{ marginBottom: 8 }}
              testID="overpass-unavailable-banner"
            />
          ) : null}

          {error ? (
            <TouchableOpacity style={styles.errorBox} onPress={searchWalmart} activeOpacity={0.7}>
              <Ionicons name="alert-circle" size={20} color="#ef4444" />
              <Text style={styles.errorText}>{error}</Text>
              <Text style={styles.retryText}>Tap to retry</Text>
            </TouchableOpacity>
          ) : null}
        </View>

        {spots.length > 0 && (
          <View style={styles.resultsContainer}>
            <Text style={styles.resultsTitle}>Found {spots.length} Walmart Location{spots.length !== 1 ? 's' : ''}</Text>
            {groupSpots(spots).map((group) => (
              <View key={group.label} style={styles.groupSection}>
                <Text style={styles.groupLabel}>{group.label}</Text>
                {group.items.map((spot, index) => (
                  <View key={`${spot.name}-${spot.latitude}-${spot.longitude}-${index}`} style={styles.spotCard}>
                    <View style={styles.spotHeader}>
                      <View style={styles.spotHeaderLeft}>
                        <Text style={styles.spotName}>{spot.label || spot.name}</Text>
                        <View style={styles.spotTypeRow}>
                          <View style={styles.spotTypeBadge}>
                            <Text style={styles.spotTypeBadgeText}>{spot.category}</Text>
                          </View>
                          <Text style={styles.distancePill}>{spot.distance_miles.toFixed(1)} mi</Text>
                        </View>
                      </View>
                      <Ionicons name="car" size={22} color="#22c55e" />
                    </View>

                    <View style={styles.spotQuickInfo}>
                      {spot.address ? (
                        <View style={styles.quickInfoItem}>
                          <Ionicons name="location" size={16} color="#9ca3af" />
                          <Text style={styles.quickInfoText} numberOfLines={1}>{spot.address}</Text>
                        </View>
                      ) : null}
                    </View>

                    <View style={styles.spotDetails}>
                      <Text style={styles.spotDescription}>{spot.notes || 'Free overnight RV stays welcome. Call ahead to confirm with store manager.'}</Text>
                      {spot.hours ? (
                        <View style={styles.detailSection}>
                          <Text style={styles.detailLabel}>Hours:</Text>
                          <Text style={styles.detailValue}>{spot.hours}</Text>
                        </View>
                      ) : null}
                      {spot.phone ? (
                        <View style={styles.detailSection}>
                          <Text style={styles.detailLabel}>Phone:</Text>
                          <TouchableOpacity onPress={() => Linking.openURL(`tel:${spot.phone}`)}>
                            <Text style={[styles.detailValue, styles.link]}>{spot.phone}</Text>
                          </TouchableOpacity>
                        </View>
                      ) : null}
                      {spot.website ? (
                        <View style={styles.detailSection}>
                          <Text style={styles.detailLabel}>Website:</Text>
                          <TouchableOpacity onPress={() => Linking.openURL(spot.website!)}>
                            <Text style={[styles.detailValue, styles.link]}>Open site</Text>
                          </TouchableOpacity>
                        </View>
                      ) : null}

                      <TouchableOpacity style={styles.navigateButton} onPress={() => openInMaps(spot)}>
                        <Ionicons name="navigate" size={18} color="#fff" />
                        <Text style={styles.navigateButtonText}>Directions in Google Maps</Text>
                      </TouchableOpacity>
                    </View>
                  </View>
                ))}
              </View>
            ))}
          </View>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#18181b',
  },
  backButton: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingVertical: 12,
    gap: 8,
  },
  backText: {
    color: '#fff',
    fontSize: 16,
    fontWeight: '600',
  },
  content: {
    flex: 1,
    paddingHorizontal: 16,
  },
  card: {
    backgroundColor: '#27272a',
    borderRadius: 16,
    padding: 20,
    marginBottom: 16,
  },
  title: {
    fontSize: 24,
    fontWeight: 'bold',
    color: '#e5e7eb',
    marginBottom: 8,
  },
  subtitle: {
    fontSize: 14,
    color: '#9ca3af',
    marginBottom: 16,
  },
  locationBox: {
    backgroundColor: '#1f1f23',
    borderRadius: 12,
    padding: 14,
    marginBottom: 16,
  },
  locationHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  locationLabel: {
    color: '#e5e7eb',
    fontSize: 14,
    fontWeight: '600',
    flex: 1,
  },
  refreshLocationBtn: {
    padding: 6,
    borderRadius: 8,
    backgroundColor: '#22c55e20',
  },
  locationCoords: {
    color: '#9ca3af',
    fontSize: 13,
    marginTop: 8,
  },
  inputRow: {
    marginTop: 12,
    marginBottom: 12,
  },
  label: {
    color: '#d1d5db',
    marginBottom: 6,
  },
  input: {
    backgroundColor: '#1f1f23',
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    color: '#fff',
    borderWidth: 1,
    borderColor: '#3f3f46',
  },
  calculateButton: {
    backgroundColor: '#22c55e',
    paddingVertical: 14,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
    flexDirection: 'row',
    gap: 8,
  },
  buttonDisabled: {
    opacity: 0.6,
  },
  calculateButtonText: {
    color: '#0f172a',
    fontSize: 16,
    fontWeight: '700',
  },
  errorBox: {
    marginTop: 12,
    backgroundColor: '#3f3f46',
    borderRadius: 10,
    padding: 12,
    borderWidth: 1,
    borderColor: '#ef4444',
    gap: 6,
  },
  errorText: {
    color: '#ef4444',
  },
  retryText: {
    color: '#eab308',
    fontSize: 12,
  },
  resultsContainer: {
    backgroundColor: '#18181b',
    paddingBottom: 32,
  },
  resultsTitle: {
    color: '#e5e7eb',
    fontSize: 18,
    fontWeight: '700',
    marginBottom: 12,
    paddingHorizontal: 4,
  },
  groupSection: {
    marginBottom: 12,
    gap: 8,
  },
  groupLabel: {
    color: '#9ca3af',
    fontSize: 13,
    marginBottom: 4,
    paddingHorizontal: 4,
  },
  spotCard: {
    backgroundColor: '#1f1f23',
    borderRadius: 14,
    padding: 16,
    marginBottom: 12,
    borderWidth: 1,
    borderColor: '#3f3f46',
  },
  spotHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  spotHeaderLeft: {
    flex: 1,
    gap: 6,
  },
  spotName: {
    color: '#fff',
    fontSize: 18,
    fontWeight: '700',
  },
  spotTypeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  spotTypeBadge: {
    backgroundColor: '#22c55e33',
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#22c55e',
  },
  spotTypeBadgeText: {
    color: '#22c55e',
    fontWeight: '700',
  },
  distancePill: {
    backgroundColor: '#0f172a',
    color: '#e5e7eb',
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 8,
    fontSize: 12,
  },
  spotQuickInfo: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    marginTop: 8,
  },
  quickInfoItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  quickInfoText: {
    color: '#d1d5db',
  },
  spotDetails: {
    marginTop: 12,
    gap: 10,
  },
  spotDescription: {
    color: '#e5e7eb',
    lineHeight: 20,
  },
  detailSection: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  detailLabel: {
    color: '#9ca3af',
    fontWeight: '600',
  },
  detailValue: {
    color: '#e5e7eb',
    flexShrink: 1,
  },
  link: {
    color: '#22c55e',
    textDecorationLine: 'underline',
  },
  navigateButton: {
    marginTop: 8,
    backgroundColor: '#22c55e',
    borderRadius: 12,
    paddingVertical: 12,
    alignItems: 'center',
    flexDirection: 'row',
    justifyContent: 'center',
    gap: 8,
  },
  navigateButtonText: {
    color: '#0f172a',
    fontWeight: '700',
  },
});
