import React, { useState } from 'react';
import { View, Text, StyleSheet, TouchableOpacity, TextInput, Modal, ActivityIndicator, Platform, ScrollView, Alert } from 'react-native';
import axios from 'axios';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useRouter } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { API_BASE, buildUrl } from '../lib/apiConfig';
import { useLocationSearch } from '../lib/useLocationSearch';
import LocationSearchBox from '../lib/components/LocationSearchBox';

export default function ConnectivityScreen() {
  const router = useRouter();

  // ── Location (manual search + explicit GPS only) ────────────────────
  const {
    lat: latitude, lon: longitude,
    locationLabel, locationLoading,
    locationQuery, suggestions, showSuggestions,
    handleLocationQueryChange, selectSuggestion,
    clearManualLocation, triggerGps, setShowSuggestions,
  } = useLocationSearch('connectivityLoc');

  
  // Cell inputs
  const [carrier, setCarrier] = useState<'verizon' | 'att' | 'tmobile'>('att');

  // UI state
  const [loading, setLoading] = useState(false);
  const [cellResult, setCellResult] = useState<string | null>(null);
  const [cellResultData, setCellResultData] = useState<any>(null);



  const refreshLocation = async () => {
    await triggerGps();
  };

  const useCurrentLocation = async () => {
    await triggerGps();
  };

  const runCellPrediction = async () => {
    const parsedLat = parseFloat(latitude);
    const parsedLon = parseFloat(longitude);
    if (isNaN(parsedLat) || isNaN(parsedLon)) {
      setCellResult('Error: Please enter a location or tap "Use My Location" before running the prediction.');
      return;
    }
    setLoading(true);
    setCellResult(null);
    setCellResultData(null);
    try {
      const payload = {
        carrier,
        lat: parsedLat,
        lon: parsedLon,
      };

      try {
        const resp = await axios.post(buildUrl('connectivity/cell-probability'), payload);
        const d = resp.data;
        setCellResultData(d);
        setCellResult(`${d.bar_estimate} probability: ${(d.probability * 100).toFixed(0)}%. ${d.explanation}`);
      } catch (err: any) {
        console.error('Cell prediction error:', err);
        // Show actual error details for debugging
        const errorDetail = err?.response?.data?.detail || err?.message || 'Unknown error';
        setCellResult(`Error: ${errorDetail}`);
      }
    } finally {
      setLoading(false);
    }
  };

  return (
    <View style={styles.container}>
      <SafeAreaView style={styles.safeArea}>
        {/* Back Button */}
        <TouchableOpacity onPress={() => router.back()} style={styles.backButton}>
          <Ionicons name="arrow-back" size={24} color="#fff" />
          <Text style={styles.backText}>Back</Text>
        </TouchableOpacity>
        
        <ScrollView style={styles.content}>
          <View style={styles.card}>
            <Text style={styles.title}>Connectivity</Text>
            <Text style={styles.subtitle}>Check cellular connectivity by carrier</Text>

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
              accentColor="#06b6d4"
            />

            <View style={styles.tabContent}>
              <Text style={styles.helpText}>
                Select your carrier and use your GPS location to predict signal strength at your campsite.
              </Text>
              
              <View style={styles.inputRow}>
                <Text style={styles.label}>Carrier</Text>
                <View style={styles.carrierRow}>
                  {(['att', 'verizon', 'tmobile'] as const).map((c) => (
                    <TouchableOpacity
                      key={c}
                      onPress={() => { setCarrier(c); setCellResult(null); setCellResultData(null); }}
                      style={[styles.carrierBtn, carrier === c && styles.carrierBtnActive]}
                    >
                      <Text style={[styles.carrierText, carrier === c && styles.carrierTextActive]}>
                        {c.toUpperCase()}
                      </Text>
                    </TouchableOpacity>
                  ))}
                </View>
              </View>

              <TouchableOpacity onPress={runCellPrediction} style={styles.cta}>
                {loading ? <ActivityIndicator color="#1a1a1a" /> : <Text style={styles.ctaText}>Predict Signal</Text>}
              </TouchableOpacity>

              {cellResult && (
                <View style={styles.resultCard}>
                  <Text style={styles.resultTitle}>📱 Signal Prediction</Text>
                  {cellResultData && (
                    <>
                      <View style={styles.signalBox}>
                        <Text style={styles.signalBars}>{cellResultData.bar_estimate}</Text>
                        <Text style={styles.signalProb}>{(cellResultData.probability * 100).toFixed(0)}% probability</Text>
                      </View>
                      <Text style={styles.resultExplanation}>{cellResultData.explanation}</Text>
                      <Text style={styles.carrierInfo}>Carrier: {cellResultData.carrier.toUpperCase()}</Text>
                      <Text style={styles.disclaimerText}>⚠️ Heuristic estimate based on carrier coverage patterns. For exact coverage check your carrier's map.</Text>
                    </>
                  )}
                  {!cellResultData && <Text style={styles.result}>{cellResult}</Text>}
                </View>
              )}
            </View>
        </View>
      </ScrollView>
      </SafeAreaView>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#0a0a0a' },
  safeArea: { flex: 1, padding: 16 },
  backButton: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 16,
    gap: 8,
  },
  backText: {
    color: '#fff',
    fontSize: 16,
    fontWeight: '600',
  },
  content: { flex: 1 },
  card: { backgroundColor: '#18181b', borderRadius: 12, padding: 16, gap: 12, marginBottom: 16 },
  title: { color: '#fff', fontSize: 20, fontWeight: '800' },
  subtitle: { color: '#d4d4d8' },
  locationInfo: { flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: '#111827', padding: 10, borderRadius: 8 },
  locationText: { color: '#d4d4d8', fontSize: 12, flex: 1 },
  refreshBtn: { padding: 4 },
  locationButton: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, backgroundColor: '#1f2937', paddingVertical: 10, borderRadius: 8, borderWidth: 1, borderColor: '#06b6d4' },
  locationButtonText: { color: '#06b6d4', fontWeight: '600', fontSize: 14 },
  tabRow: { flexDirection: 'row', gap: 8 },
  tabBtn: { flex: 1, backgroundColor: '#111827', paddingVertical: 10, borderRadius: 8, alignItems: 'center' },
  tabBtnActive: { backgroundColor: '#eab308' },
  tabText: { color: '#9ca3af', fontWeight: '700' },
  tabTextActive: { color: '#1a1a1a' },
  tabContent: { gap: 12 },
  helpText: { color: '#9ca3af', fontSize: 13, lineHeight: 18, fontStyle: 'italic' },
  inputRow: { gap: 6 },
  label: { color: '#e4e4e7', fontWeight: '600' },
  input: { backgroundColor: '#111827', color: '#fff', borderRadius: 8, paddingHorizontal: 12, paddingVertical: 10 },
  carrierRow: { flexDirection: 'row', gap: 8 },
  carrierBtn: { backgroundColor: '#111827', paddingVertical: 8, paddingHorizontal: 12, borderRadius: 8 },
  carrierBtnActive: { backgroundColor: '#eab308' },
  carrierText: { color: '#9ca3af', fontWeight: '700' },
  carrierTextActive: { color: '#1a1a1a' },
  cta: { backgroundColor: '#eab308', paddingVertical: 12, borderRadius: 8, alignItems: 'center' },
  ctaText: { color: '#1a1a1a', fontWeight: '800' },
  result: { backgroundColor: '#111827', borderRadius: 8, padding: 12, color: '#e5e7eb' },
  resultCard: { backgroundColor: '#111827', borderRadius: 8, padding: 16, gap: 12, marginTop: 8 },
  resultTitle: { color: '#06b6d4', fontSize: 16, fontWeight: '700' },
  signalBox: { backgroundColor: '#1f2937', borderRadius: 8, padding: 16, alignItems: 'center', borderWidth: 2, borderColor: '#06b6d4' },
  signalBars: { color: '#fff', fontSize: 28, fontWeight: '800' },
  signalProb: { color: '#9ca3af', fontSize: 14, marginTop: 4 },
  resultExplanation: { color: '#d4d4d8', fontSize: 14, lineHeight: 20 },
  carrierInfo: { color: '#9ca3af', fontSize: 12, fontStyle: 'italic' },
  disclaimerText: { color: '#6b7280', fontSize: 11, marginTop: 8, lineHeight: 15 },
  riskBox: { backgroundColor: '#1f2937', borderRadius: 8, padding: 16, alignItems: 'center', borderWidth: 2 },
  riskLabel: { color: '#9ca3af', fontSize: 12, marginBottom: 4 },
  riskValue: { color: '#fff', fontSize: 24, fontWeight: '800' },
  riskScore: { color: '#d4d4d8', fontSize: 13, marginTop: 4 },
  reasonsBox: { backgroundColor: '#1f2937', borderRadius: 8, padding: 12 },
  reasonsTitle: { color: '#fbbf24', fontSize: 13, fontWeight: '700', marginBottom: 6 },
  reasonText: { color: '#d4d4d8', fontSize: 12, marginBottom: 2 },
  // Location box styles
  locationBox: {
    backgroundColor: '#1f1f23',
    borderRadius: 12,
    padding: 14,
    marginBottom: 16,
    borderWidth: 1,
    borderColor: '#06b6d420',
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
    backgroundColor: '#06b6d415',
    justifyContent: 'center',
    alignItems: 'center',
  },
  locationBoxCoords: {
    color: '#06b6d4',
    fontSize: 15,
    fontWeight: '600',
    fontFamily: 'monospace',
  },
});
