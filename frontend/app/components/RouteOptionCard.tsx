import React, { useState } from 'react';
import { View, Text, TouchableOpacity, StyleSheet } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import {
  RouteOption,
  formatAddedDistance,
  formatAddedDuration,
  getRiskLabelText,
  getRiskLabelColor,
  getOnRouteAdvisories,
  getZoneOnlyAdvisories,
  formatAdvisorySummary,
  formatAdvisoryDetailLine,
  getUncertaintyDisplayText,
  getRouteExposureMiles,
  buildCardAccessibilityLabel,
} from '../utils/routeComparison';

interface RouteOptionCardProps {
  option: RouteOption;
  color: string;
  isSelected: boolean;
  onPress: () => void;
  /** Overrides option.label when provided (e.g. "Safest Route" / "Fastest Route" / "Shortest
   * Route") — computed by the caller via getRouteLabel so every card and the sticky nav
   * button always agree on the same wording. */
  displayLabel?: string;
  /** Larger, visually distinct styling for the one recommended route shown at the top. */
  prominent?: boolean;
  /** Plain-English delta vs. the recommended route, e.g. "28 minutes longer and 14 miles
   * farther" — omitted entirely for the recommended card itself. */
  comparisonText?: string;
}

function formatDuration(minutes: number): string {
  const hours = Math.floor(minutes / 60);
  const mins = Math.round(minutes % 60);
  if (hours === 0) return `${mins} min`;
  return mins > 0 ? `${hours}h ${mins}m` : `${hours}h`;
}

/** Single one-line, collapsed-by-default advisory summary covering both "On Your Route"
 * (confirmed polygon overlap) and "General Alerts in Your Area" (zone-only/unconfirmed)
 * groups — kept as ONE visible line per card (not two) to match the simplified-card
 * requirement, while the expanded detail view still lists each group under its own
 * heading so the on-route-vs-general-area distinction is never lost, only collapsed. */
function AdvisorySummary({
  groups,
}: {
  groups: { title: string; advisories: ReturnType<typeof getOnRouteAdvisories>; iconColor: string }[];
}) {
  const [expanded, setExpanded] = useState(false);
  const nonEmpty = groups.filter((g) => g.advisories.length > 0);
  if (nonEmpty.length === 0) return null;
  const combined = nonEmpty.flatMap((g) => g.advisories);
  const summaryText = formatAdvisorySummary(combined);
  const iconColor = nonEmpty[0].iconColor;
  return (
    <View style={styles.advisoriesBlock}>
      <TouchableOpacity
        style={styles.advisoriesSummaryRow}
        onPress={() => setExpanded((prev) => !prev)}
        accessibilityRole="button"
        accessibilityState={{ expanded }}
        accessibilityLabel={`${summaryText}. ${expanded ? 'Hide' : 'Show'} details.`}
      >
        <Ionicons name="warning-outline" size={14} color={iconColor} />
        <Text style={[styles.advisoriesSummaryText, { color: iconColor }]}>{summaryText}</Text>
        <Text style={styles.advisoriesToggleText}>{expanded ? 'Hide details' : 'View details'}</Text>
      </TouchableOpacity>
      {expanded && nonEmpty.map((group) => (
        <View key={group.title} style={styles.advisoriesDetailList}>
          <Text style={styles.advisoriesGroupTitle}>{group.title}</Text>
          {group.advisories.map((advisory) => (
            <Text key={advisory.alert_id} style={styles.advisoriesDetailLine}>
              • {formatAdvisoryDetailLine(advisory)}
            </Text>
          ))}
        </View>
      ))}
    </View>
  );
}

export default function RouteOptionCard({ option, color, isSelected, onPress, displayLabel, prominent, comparisonText }: RouteOptionCardProps) {
  const { badge, risk } = option;
  const onRouteAdvisories = getOnRouteAdvisories(risk);
  const generalAreaAdvisories = getZoneOnlyAdvisories(risk);
  const exposureMiles = getRouteExposureMiles(risk);

  return (
    <TouchableOpacity
      style={[
        styles.card,
        isSelected && styles.cardSelected,
        prominent && styles.cardProminent,
        { borderLeftColor: color },
      ]}
      onPress={onPress}
      activeOpacity={0.8}
      accessibilityRole="radio"
      accessibilityState={{ selected: isSelected }}
      accessibilityLabel={buildCardAccessibilityLabel(option)}
    >
      <View style={styles.row}>
        <View style={[styles.pill, prominent && styles.pillProminent, { backgroundColor: color }]}>
          <Text style={styles.pillText}>{option.index + 1}</Text>
        </View>
        <View style={styles.info}>
          <Text style={[styles.label, prominent && styles.labelProminent]}>{displayLabel ?? option.label}</Text>
          <Text style={styles.stats}>
            {Math.round(option.distanceMiles)} mi · {formatDuration(option.durationMinutes)}
            {option.addedDistanceMiles !== null && !comparisonText && (
              <Text style={styles.added}>
                {'  ('}{formatAddedDistance(option.addedDistanceMiles)}{' / '}{formatAddedDuration(option.addedDurationMinutes)}{')'}
              </Text>
            )}
          </Text>
          {comparisonText ? <Text style={styles.comparisonText}>{comparisonText}</Text> : null}
          {risk && (
            <Text style={[styles.riskLevel, { color: getRiskLabelColor(risk) }]}>
              {getRiskLabelText(risk)}
              {exposureMiles > 0 ? ` · ${exposureMiles.toFixed(1)} mi in warning zones` : ''}
            </Text>
          )}
        </View>
        <Ionicons
          name={isSelected ? 'radio-button-on' : 'radio-button-off'}
          size={22}
          color={isSelected ? color : '#6b7280'}
        />
      </View>

      {badge.kind === 'lower_risk' && (
        <View style={styles.badgeRow}>
          <Ionicons name="shield-checkmark" size={14} color="#22c55e" />
          <Text style={styles.badgeLowerRisk}>Less weather exposure (+{badge.pointsBetter} pts)</Text>
        </View>
      )}
      {badge.kind === 'restricted' && (
        <View style={styles.badgeRow}>
          <Ionicons name="warning" size={14} color="#ef4444" />
          <Text style={styles.badgeRestricted}>Bridge/height restriction — not suitable for this vehicle</Text>
        </View>
      )}
      {badge.kind === 'uncertain' && (
        <View style={styles.badgeRow}>
          <Ionicons name="help-circle" size={14} color="#a1a1aa" />
          <Text style={styles.badgeUncertain}>{getUncertaintyDisplayText(risk)}</Text>
        </View>
      )}

      <AdvisorySummary
        groups={[
          { title: 'On Your Route', advisories: onRouteAdvisories, iconColor: '#eab308' },
          { title: 'General Alerts in Your Area', advisories: generalAreaAdvisories, iconColor: '#a1a1aa' },
        ]}
      />
    </TouchableOpacity>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: '#27272a',
    borderRadius: 12,
    padding: 12,
    marginHorizontal: 16,
    marginBottom: 10,
    borderLeftWidth: 4,
  },
  cardSelected: {
    backgroundColor: '#323238',
  },
  cardProminent: {
    padding: 16,
    borderLeftWidth: 6,
    borderWidth: 1,
    borderColor: '#3f3f46',
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  pill: {
    width: 26,
    height: 26,
    borderRadius: 13,
    justifyContent: 'center',
    alignItems: 'center',
  },
  pillProminent: {
    width: 34,
    height: 34,
    borderRadius: 17,
  },
  pillText: {
    color: '#fff',
    fontWeight: '700',
    fontSize: 13,
  },
  info: {
    flex: 1,
  },
  label: {
    color: '#fff',
    fontSize: 14,
    fontWeight: '700',
  },
  labelProminent: {
    fontSize: 18,
  },
  stats: {
    color: '#d4d4d8',
    fontSize: 12,
    marginTop: 2,
  },
  added: {
    color: '#a1a1aa',
    fontSize: 12,
  },
  comparisonText: {
    color: '#a1a1aa',
    fontSize: 12,
    marginTop: 2,
  },
  riskLevel: {
    fontSize: 12,
    fontWeight: '600',
    marginTop: 2,
  },
  badgeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginTop: 8,
  },
  badgeLowerRisk: {
    color: '#22c55e',
    fontSize: 12,
    fontWeight: '600',
  },
  badgeRestricted: {
    color: '#ef4444',
    fontSize: 12,
    fontWeight: '600',
  },
  badgeUncertain: {
    color: '#a1a1aa',
    fontSize: 12,
    fontStyle: 'italic',
  },
  advisoriesBlock: {
    marginTop: 8,
  },
  advisoriesSummaryRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  advisoriesSummaryText: {
    fontSize: 12,
    fontWeight: '600',
    flexShrink: 1,
  },
  advisoriesGroupTitle: {
    color: '#d4d4d8',
    fontSize: 11,
    fontWeight: '700',
    marginTop: 4,
  },
  advisoriesToggleText: {
    color: '#60a5fa',
    fontSize: 12,
    fontWeight: '600',
    marginLeft: 'auto',
  },
  advisoriesDetailList: {
    marginTop: 6,
    paddingLeft: 20,
  },
  advisoriesDetailLine: {
    color: '#d4d4d8',
    fontSize: 12,
    marginTop: 3,
    flexShrink: 1,
  },
});

