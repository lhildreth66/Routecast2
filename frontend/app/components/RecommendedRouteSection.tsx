import React from 'react';
import { View, Text, TouchableOpacity, StyleSheet } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import {
  RouteOption,
  WeatherRerouteAssessment,
  getRecommendationReason,
  getRiskLabelText,
  getRiskLabelColor,
  getRouteExposureMiles,
} from '../utils/routeComparison';

function formatDuration(minutes: number): string {
  const hours = Math.floor(minutes / 60);
  const mins = Math.round(minutes % 60);
  if (hours === 0) return `${mins} min`;
  return mins > 0 ? `${hours}h ${mins}m` : `${hours}h`;
}

interface RecommendedRouteSectionProps {
  recommended: RouteOption;
  weatherReroute: WeatherRerouteAssessment | null | undefined;
  /** Whether any other route options exist at all — only affects the reason text (e.g. "only
   * available route" vs. "quickest practical eligible route"), never gates the map link. */
  hasAlternates: boolean;
  /** Opens the single-route "View Recommended Route Map" view. Always available — showing the
   * recommended route's own map/weather overlay is useful even when there are no alternatives. */
  onOpenRouteMap: () => void;
  /** Tall vehicles only: replaces the "Recommended" wording and the weather-based reason. */
  tall?: { cardTitle: string; note: string; blocked: boolean; planned: boolean } | null;
}

/** The ONE prominent recommendation shown on the default Android results screen — no per-route
 * type labels ("Current"/"Safest"/"Fastest"), no advisory expand/collapse (that detail lives
 * only in the existing Weather Alerts area), no list of alternatives. A single fixed title,
 * the route's own stats/risk, one honest reason sentence, and one short disclaimer. Kept as
 * its own small, dependency-free component (no WebView/expo-speech/axios) so it can be
 * rendered and verified in isolation, independent of the rest of the large route.tsx screen. */
export default function RecommendedRouteSection({
  recommended,
  weatherReroute,
  hasAlternates,
  onOpenRouteMap,
  tall,
}: RecommendedRouteSectionProps) {
  const { risk } = recommended;
  const exposureMiles = getRouteExposureMiles(risk);
  const reason = tall ? tall.note : getRecommendationReason(recommended, weatherReroute, hasAlternates);
  const accent = !tall ? '#eab308' : tall.blocked ? '#ef4444' : tall.planned ? '#60a5fa' : '#f59e0b';

  return (
    <View style={[styles.card, { borderLeftColor: accent }]} testID="recommended-route-section">
      <View style={styles.titleRow}>
        <Ionicons name={!tall ? 'star' : tall.blocked || !tall.planned ? 'warning' : 'navigate'} size={18} color={accent} />
        <Text style={styles.title}>{tall ? tall.cardTitle : 'Recommended Route'}</Text>
      </View>

      <Text style={styles.stats}>
        {Math.round(recommended.distanceMiles)} mi · {formatDuration(recommended.durationMinutes)}
      </Text>

      {risk && (
        <Text style={[styles.riskLine, { color: getRiskLabelColor(risk) }]}>
          {/* On a height/clearance card, make clear this rating is about weather, not bridges. */}
          {tall ? getRiskLabelText(risk).replace(/^Risk:/, 'Weather risk:') : getRiskLabelText(risk)}
          {exposureMiles > 0 ? ` · ${exposureMiles.toFixed(1)} mi in warning zones` : ''}
        </Text>
      )}

      {reason ? <Text style={styles.reasonText}>{reason}</Text> : null}

      {tall ? (
        <Text style={styles.disclaimerText}>
          The risk rating above is weather only — it does not measure bridge clearance.
        </Text>
      ) : weatherReroute ? (
        <Text style={styles.disclaimerText}>
          This reflects calculated weather exposure, not a guarantee of road safety.
        </Text>
      ) : null}

      <TouchableOpacity
        style={styles.advancedLink}
        onPress={onOpenRouteMap}
        accessibilityRole="button"
      >
        <Text style={styles.advancedLinkText}>{tall ? 'View Route Map' : 'View Recommended Route Map'}</Text>
        <Ionicons name="chevron-forward" size={14} color="#71717a" />
      </TouchableOpacity>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: '#27272a',
    borderRadius: 12,
    padding: 16,
    marginHorizontal: 16,
    marginTop: 10,
    marginBottom: 4,
    borderLeftWidth: 6,
    borderLeftColor: '#eab308',
  },
  titleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginBottom: 6,
  },
  title: {
    color: '#fff',
    fontSize: 18,
    fontWeight: '700',
  },
  stats: {
    color: '#d4d4d8',
    fontSize: 14,
    marginBottom: 2,
  },
  riskLine: {
    fontSize: 13,
    fontWeight: '600',
    marginBottom: 8,
  },
  reasonText: {
    color: '#d4d4d8',
    fontSize: 13,
    lineHeight: 18,
  },
  disclaimerText: {
    color: '#a1a1aa',
    fontSize: 11,
    fontStyle: 'italic',
    marginTop: 8,
  },
  advancedLink: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
    marginTop: 12,
    paddingVertical: 4,
  },
  advancedLinkText: {
    color: '#71717a',
    fontSize: 12,
    fontWeight: '600',
    textDecorationLine: 'underline',
  },
});
