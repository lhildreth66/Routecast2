import React from 'react';
import { View, Text, StyleSheet, ScrollView } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

export default function TermsOfService() {
  return (
    <SafeAreaView style={styles.container}>
      <ScrollView contentContainerStyle={styles.content}>
        <Text style={styles.title}>Terms of Service</Text>
        <Text style={styles.updated}>Last updated: 2026-12-24</Text>

        <Text style={styles.heading}>1. Your Agreement</Text>
        <Text style={styles.body}>
          By using RouteCast, you agree to these terms. If you do not agree, do not use the service.
        </Text>

        <Text style={styles.heading}>2. Use of Service</Text>
        <Text style={styles.body}>
          RouteCast provides route-based weather insights and, for tall vehicles, height-aware route
          planning and bridge-clearance information. All of it is for informational and planning
          purposes only. You are solely responsible for safe driving decisions, for obeying all
          posted signs and traffic laws, and for confirming that every road, bridge, and overpass on
          your route can safely accommodate your vehicle.
        </Text>

        <Text style={styles.heading}>3. Bridge Clearance and Height-Aware Routing</Text>
        <Text style={styles.body}>
          RouteCast is not a substitute for verifying your own route and the posted clearance of every
          bridge and overpass you approach. Height-aware routing and bridge-clearance data come from
          third-party map providers and public data sources that may be incomplete, outdated, or
          inaccurate. RouteCast cannot detect every low bridge, temporary restriction, seasonal
          change, construction, or recently re-signed clearance, and it cannot guarantee that any
          route is free of height, weight, length, or other restrictions.
        </Text>
        <Text style={styles.body}>
          A route is never represented as "safe." When RouteCast plans a route around your vehicle
          height, it means only that no known restriction was found in the available data — not that
          the route is clear. Always watch for and obey posted clearance signs, and when in doubt, do
          not proceed. If you hand off navigation to a third-party maps application, that application
          may ignore your vehicle height and choose a different route; you are responsible for the
          route you actually drive.
        </Text>

        <Text style={styles.heading}>4. Accounts</Text>
        <Text style={styles.body}>
          Keep your login credentials secure. You are responsible for activity under your account. We may suspend accounts for abuse.
        </Text>

        <Text style={styles.heading}>5. Billing</Text>
        <Text style={styles.body}>
          Paid plans auto-renew until canceled. Fees are non-refundable except where required by law. Manage subscriptions in-app.
        </Text>

        <Text style={styles.heading}>6. Disclaimers and Limitation of Liability</Text>
        <Text style={styles.body}>
          RouteCast is provided "as is" and "as available," without warranties of any kind, express or
          implied, including fitness for a particular purpose and accuracy of weather, routing, or
          clearance data. Weather and road conditions can change at any time.
        </Text>
        <Text style={styles.body}>
          To the fullest extent permitted by law, RouteCast, Hildreth Technologies LLC, and its
          owners, affiliates, and data providers are not liable for any direct, indirect, incidental,
          consequential, or other damages, including bridge or overpass strikes, property damage,
          injury, death, fines, delays, or losses, arising from your use of or reliance on the
          service. You assume all risk for your driving and route decisions. Some jurisdictions do not
          allow certain limitations, so some of the above may not apply to you.
        </Text>

        <Text style={styles.heading}>7. Contact</Text>
        <Text style={styles.body}>
          Questions about these terms? Email support@routecastweather.com.
        </Text>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#0b0b12' },
  content: { padding: 20, gap: 14 },
  title: { fontSize: 28, fontWeight: '700', color: '#f8fafc' },
  updated: { fontSize: 14, color: '#94a3b8' },
  heading: { fontSize: 18, fontWeight: '600', color: '#e2e8f0', marginTop: 8 },
  body: { fontSize: 16, color: '#cbd5e1', lineHeight: 22 },
});
