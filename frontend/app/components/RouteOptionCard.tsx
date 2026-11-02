import React, { useState } from 'react';
import { View, Text, TouchableOpacity, StyleSheet } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import {
  RouteOption,
  formatAddedDistance,
  formatAddedDuration,
  getRiskLevelColor,
  getAllRelevantAdvisories,
  formatAdvisorySummary,
  formatAdvisoryDetailLine,
  getUncertaintyDisplayText,
  buildCardAccessibilityLabel,
} from '../utils/routeComparison';

interface RouteOptionCardProps {
  option: RouteOption;
  color: string;
  isSelected: boolean;
  onPress: () => void;
}

function formatDuration(minutes: number): string {
  const hours = Math.floor(minutes / 60);
  const mins = Math.round(minutes % 60);
  if (hours === 0) return `${mins} min`;
  return mins > 0 ? `${hours}h ${mins}m` : `${hours}h`;
}

export default function RouteOptionCard({ option, color, isSelected, onPress }: RouteOptionCardProps) {
  const { badge, risk } = option;
  const [detailsExpanded, setDetailsExpanded] = useState(false);
  const advisories = getAllRelevantAdvisories(risk);

  return (
    <TouchableOpacity
      style={[styles.card, isSelected && styles.cardSelected, { borderLeftColor: color }]}
      onPress={onPress}
      activeOpacity={0.8}
      accessibilityRole="radio"
      accessibilityState={{ selected: isSelected }}
      accessibilityLabel={buildCardAccessibilityLabel(option)}
    >
      <View style={styles.row}>
        <View style={[styles.pill, { backgroundColor: color }]}>
          <Text style={styles.pillText}>{option.index + 1}</Text>
        </View>
        <View style={styles.info}>
          <Text style={styles.label}>{option.label}</Text>
          <Text style={styles.stats}>
            {Math.round(option.distanceMiles)} mi · {formatDuration(option.durationMinutes)}
            {option.addedDistanceMiles !== null && (
              <Text style={styles.added}>
                {'  ('}{formatAddedDistance(option.addedDistanceMiles)}{' / '}{formatAddedDuration(option.addedDurationMinutes)}{')'}
              </Text>
            )}
          </Text>
          {risk && (
            <Text style={[styles.riskLevel, { color: getRiskLevelColor(risk.risk_level) }]}>
              Risk: {risk.risk_level.charAt(0).toUpperCase() + risk.risk_level.slice(1)}
              {risk.hazard_count > 0 ? ` · ${risk.hazard_count} hazard${risk.hazard_count === 1 ? '' : 's'}` : ''}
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

      {advisories.length > 0 && (
        <View style={styles.advisoriesBlock}>
          <TouchableOpacity
            style={styles.advisoriesSummaryRow}
            onPress={() => setDetailsExpanded((prev) => !prev)}
            accessibilityRole="button"
            accessibilityState={{ expanded: detailsExpanded }}
            accessibilityLabel={`${formatAdvisorySummary(advisories)}. ${detailsExpanded ? 'Hide' : 'Show'} details.`}
          >
            <Ionicons name="warning-outline" size={14} color="#eab308" />
            <Text style={styles.advisoriesSummaryText}>{formatAdvisorySummary(advisories)}</Text>
            <Text style={styles.advisoriesToggleText}>{detailsExpanded ? 'Hide details' : 'View details'}</Text>
          </TouchableOpacity>
          {detailsExpanded && (
            <View style={styles.advisoriesDetailList}>
              {advisories.map((advisory) => (
                <Text key={advisory.alert_id} style={styles.advisoriesDetailLine}>
                  • {formatAdvisoryDetailLine(advisory)}
                </Text>
              ))}
            </View>
          )}
        </View>
      )}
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
  stats: {
    color: '#d4d4d8',
    fontSize: 12,
    marginTop: 2,
  },
  added: {
    color: '#a1a1aa',
    fontSize: 12,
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
    color: '#eab308',
    fontSize: 12,
    fontWeight: '600',
    flexShrink: 1,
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
