import React, { useState } from 'react';
import { 
  View, 
  Text, 
  StyleSheet, 
  TouchableOpacity, 
  ScrollView, 
  Dimensions,
  Platform,
  Linking,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useRouter } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';

const { width } = Dimensions.get('window');

interface GuideSection {
  id: string;
  title: string;
  icon: string;
  color: string;
  description: string;
  features: {
    name: string;
    icon: string;
    description: string;
    tips?: string[];
  }[];
}

const guideSections: GuideSection[] = [
  {
    id: 'getting-started',
    title: 'Getting Started',
    icon: 'rocket',
    color: '#8b5cf6',
    description: 'Welcome to RouteCast! Your complete weather and route planning companion.',
    features: [
      {
        name: 'Enter Your Route',
        icon: 'navigate',
        description: 'Enter origin and destination addresses on the home screen. Use the microphone for voice input.',
        tips: ['Enable location services for automatic starting point', 'Use landmarks or city names for faster entry']
      },
      {
        name: 'Select Vehicle Type',
        icon: 'car',
        description: 'Choose your vehicle: Sedan, Pickup Truck, RV, or Tractor Trailer. This affects hazard warnings and route recommendations.',
        tips: ['RV mode shows low clearance warnings', 'Tractor Trailer mode includes weigh station info']
      },
      {
        name: 'Get Route Forecast',
        icon: 'cloud',
        description: 'Enter an origin and destination to see weather conditions along the entire route. Temperature, precipitation, wind speed, and road conditions are shown at each point. This is the core route-weather function.',
      }
    ]
  },
  {
    id: 'weather-features',
    title: 'Weather Along Route',
    icon: 'thunderstorm',
    color: '#eab308',
    description: 'Real-time weather data for every point on your journey.',
    features: [
      {
        name: 'Hourly Forecasts',
        icon: 'time',
        description: 'View hour-by-hour weather for each waypoint. See temperature, precipitation chance, wind speed, and conditions.',
        tips: ['Swipe horizontally to see more hours', 'Tap a waypoint for detailed forecast']
      },
      {
        name: 'Weather Alerts',
        icon: 'warning',
        description: 'Receive NWS severe weather alerts for your route — up to 10 active alerts at a time. Alerts trigger when watches or warnings are active along your route path and refresh every 15 minutes.',
        tips: ['Red alerts = severe weather, consider delaying', 'Yellow alerts = caution, monitor conditions', 'Alerts auto-refresh every 15 minutes']
      },
      {
        name: 'Road Conditions',
        icon: 'car-sport',
        description: 'See road surface conditions based on precipitation, temperature, and recent weather. Includes ice risk, wet roads, and visibility warnings.',
        tips: ['Check "Hazards" tab for road condition summary', 'Temperature below 32°F triggers ice warnings']
      },
      {
        name: 'Weather Radar Map',
        icon: 'map',
        description: 'Advanced Weather includes a live precipitation radar overlay on your route map. View rain, snow, and storm cells in real-time with a timeline slider to see forecast movement ahead on your route.',
        tips: ['Pinch to zoom for detail', 'Radar updates every 5 minutes', 'Use timeline slider to see forecast movement']
      }
    ]
  },
  {
    id: 'smart-features',
    title: 'Smart Travel Features',
    icon: 'bulb',
    color: '#06b6d4',
    description: 'Intelligent features to optimize your travel.',
    features: [
      {
        name: 'Leave Later / Smart Delay',
        icon: 'time',
        description: 'Get recommendations on the best departure time based on weather conditions. Avoid storms by delaying your trip when conditions will improve.',
        tips: ['Shows optimal departure windows', 'Compares current vs delayed weather', 'Considers your full route, not just origin']
      },
      {
        name: 'Route to Speech',
        icon: 'volume-high',
        description: 'Listen to your route weather summary hands-free. Perfect for when you\'re packing up or doing pre-trip checks.',
        tips: ['Tap the speaker icon on route screen', 'Includes hazard warnings in audio', 'Works with Bluetooth audio']
      },
      {
        name: 'Route Monitoring',
        icon: 'radio',
        description: 'The app monitors your active route as you travel. Route conditions and weather update during the trip so you stay informed about changes without re-entering your route.',
      },
      {
        name: 'Push Notifications',
        icon: 'notifications',
        description: 'Alerts can be sent as push notifications for important route and weather updates, including severe weather warnings when the app is running in the background.',
        tips: ['Enable notifications when prompted', 'Critical alerts for tornado/flash flood', 'Customize in device settings']
      },
    ]
  },
  {
    id: 'hazards-alerts',
    title: 'Hazards & Safety Alerts',
    icon: 'alert-circle',
    color: '#ef4444',
    description: 'Stay informed about road hazards and safety concerns.',
    features: [
      {
        name: 'Bridge Height Alerts',
        icon: 'git-commit',
        description: 'Turn on Trucker Mode and enter your vehicle height, and RouteCast plans your route around known low bridges and overpasses. If a low bridge is on your route, you get a warning showing its exact clearance against your height. Built for RVs and commercial trucks.',
        tips: ['Turn on Trucker Mode and enter your height before searching', 'Shows the bridge clearance and how far under your vehicle it is', 'Not a guarantee — always obey posted clearance signs']
      },
      {
        name: 'Wind Warnings',
        icon: 'speedometer',
        description: 'High wind alerts for high-profile vehicles. Triggered when sustained winds exceed 25mph or gusts exceed 40mph.',
        tips: ['Critical for RVs and tractor trailers', 'Shows wind direction relative to route', 'Includes specific danger zones']
      },
      {
        name: 'Visibility Warnings',
        icon: 'eye-off',
        description: 'Alerts for fog, heavy rain, snow, or dust that reduces visibility below safe driving levels.',
      },
      {
        name: 'Ice & Snow Alerts',
        icon: 'snow',
        description: 'Warnings when road temperatures are near or below freezing with precipitation. Includes black ice risk assessment.',
      }
    ]
  },
  {
    id: 'boondockers',
    title: 'Boondockers Features',
    icon: 'bonfire',
    color: '#8b4513',
    description: 'Tools for off-grid camping and RV trips including free camping finder, dump station and water locator, last-chance supply finder, solar forecast, propane usage calculator, water budget planner, wind shelter advisor, connectivity checker, and campsite quality scoring.',
    features: [
      {
        name: 'Free Camping Finder',
        icon: 'leaf',
        description: 'Discover BLM land, National Forest dispersed camping, and other free camping spots near your location.',
        tips: ['Results sorted by distance', 'Shows access road conditions', 'Tap Navigate for directions']
      },
      {
        name: 'Dump Station Finder',
        icon: 'water',
        description: 'Locate RV dump stations and fresh water fill points. Includes fee info and hours when available.',
        tips: ['Filter by free vs paid', 'Shows potable water availability', 'Distance in miles from your location']
      },
      {
        name: 'Last Chance Supplies',
        icon: 'cart',
        description: 'Find grocery stores, propane refill, hardware stores, and other essential supply stops before heading to remote areas.',
        tips: ['Search before leaving cell coverage', 'Shows store types and distances', 'Includes 24-hour options']
      },
      {
        name: 'RV Dealerships',
        icon: 'construct',
        description: 'Locate nearby RV dealerships for repairs, parts, and service. Useful for emergencies on the road.',
        tips: ['Shows service types offered', 'Includes phone numbers', 'Results within 10 mile radius']
      },
      {
        name: 'Solar Forecast',
        icon: 'sunny',
        description: 'Predict daily solar energy generation based on your location, panel size, shade, and weather forecast.',
        tips: ['Enter your panel wattage', 'Accounts for cloud cover', 'Shows Wh/day estimates']
      },
      {
        name: 'Propane Usage Calculator',
        icon: 'flame',
        description: 'Estimate propane consumption based on furnace BTU, overnight temperatures, and usage patterns.',
        tips: ['Enter your furnace BTU rating', 'Accounts for duty cycle', 'Shows lbs/day consumption']
      },
      {
        name: 'Water Budget Planner',
        icon: 'water',
        description: 'Calculate how many days your fresh, gray, and black tanks will last based on usage patterns.',
        tips: ['Enter tank capacities', 'Adjust for number of people', 'Shows limiting factor']
      },
      {
        name: 'Wind Shelter Advisor',
        icon: 'compass',
        description: 'Get recommendations on how to orient your RV for best wind protection based on local terrain and weather.',
        tips: ['Enter predominant wind direction', 'Shows recommended parking bearing', 'Estimates wind reduction %']
      },
      {
        name: 'Connectivity Checker',
        icon: 'cellular',
        description: 'Predict cell signal strength (AT&T, Verizon, T-Mobile) and Starlink viability at your campsite location.',
        tips: ['Select your carrier', 'Shows signal bar estimate', 'Starlink checks horizon obstructions']
      },
      {
        name: 'Campsite Index',
        icon: 'analytics',
        description: 'Get an overall quality score (0-100) for any GPS location based on wind, shade, road access, cell signal, and more.',
        tips: ['Auto mode fetches real data', 'Manual mode for planning', 'Higher score = better campsite']
      },
      {
        name: 'Camp Prep Checklist',
        icon: 'checkbox',
        description: 'Interactive checklist for setting up camp. Never forget to chock wheels, level, or connect utilities.',
      }
    ]
  },
  {
    id: 'tractor-trailer',
    title: 'Tractor Trailer Features',
    icon: 'bus',
    color: '#3b82f6',
    description: Platform.OS === 'android'
      ? 'Truck route tools including bridge height alerts, truck stop finder, weigh station locations, truck parking, and truck services.'
      : 'Truck route tools including bridge height alerts, truck stop finder, weigh station locations, truck parking, truck services, and truck restriction information for weight, height, and hazmat routes.',
    features: [
      {
        name: 'Truck Stops & Fuel',
        icon: 'speedometer',
        description: 'Find truck stops with diesel, DEF, and amenities. Shows major chains and independent stops.',
        tips: ['Filter by amenities', 'Shows current fuel prices when available', 'Includes parking availability']
      },
      {
        name: 'Weigh Stations',
        icon: 'scale',
        description: 'Locate weigh stations along highways. Shows open/closed status when available and bypass info.',
        tips: ['Check before route planning', 'Shows PrePass/Drivewyze info', 'Distance from current location']
      },
      {
        name: 'Truck Parking',
        icon: 'car',
        description: 'Find safe overnight parking at rest areas, truck stops, and designated parking lots.',
        tips: ['Essential for HOS compliance', 'Shows security features', 'Reserve spots when available']
      },
      {
        name: 'Low Clearance Alerts',
        icon: 'alert',
        description: 'RouteCast plans your truck route around bridges and overpasses that are too low, using height-aware truck mapping. If a low clearance can\'t be avoided on your route, you get a red warning telling you not to drive it.',
        tips: ['Enter your trailer height and turn on Trucker Mode', 'Shows exact clearance in ft/in against your height', 'Map data can be incomplete — verify posted signs']
      },
      {
        name: 'Truck Services',
        icon: 'build',
        description: 'Find repair shops, tire services, truck washes, and CAT scales near your location.',
        tips: ['Filter by service type', 'Shows 24-hour availability', 'Includes phone numbers']
      },
      {
        name: 'Truck Restrictions',
        icon: 'close-circle',
        description: 'View weight limits, height restrictions, hazmat restrictions, and truck-banned routes in your area.',
        tips: ['Check before unfamiliar routes', 'Shows restriction type and limit', 'Includes tunnel restrictions']
      }
    ]
  },
  {
    id: 'tips-tricks',
    title: 'Tips & Tricks',
    icon: 'star',
    color: '#22c55e',
    description: 'Get the most out of RouteCast.',
    features: [
      {
        name: 'Voice Input',
        icon: 'mic',
        description: 'Tap the microphone icon to speak your origin and destination instead of typing.',
      },
      {
        name: 'Pull to Refresh',
        icon: 'refresh',
        description: 'Pull down on any screen to refresh data with the latest information.',
      },
      {
        name: 'Location Auto-Detect',
        icon: 'locate',
        description: 'All location-based features automatically detect your position. Tap the refresh icon to update.',
      },
      {
        name: 'Offline Planning',
        icon: 'download',
        description: 'View previously loaded routes even without internet. Data refreshes when connected.',
      },
      {
        name: 'Share Routes',
        icon: 'share',
        description: 'Share your route forecast to send route weather information to co-drivers or dispatch for coordinated trip planning.',
      }
    ]
  }
];

export default function UserGuideScreen() {
  const router = useRouter();
  const [expandedSection, setExpandedSection] = useState<string | null>('getting-started');

  const toggleSection = (sectionId: string) => {
    setExpandedSection(expandedSection === sectionId ? null : sectionId);
  };

  // Truck Restrictions is hidden on Android while its data source is unreliable, so it is also
  // dropped from the guide there. Remove this filter to bring the feature back.
  const shownFeatures = (section: GuideSection) =>
    section.features.filter((f) => !(Platform.OS === 'android' && f.name === 'Truck Restrictions'));

  return (
    <SafeAreaView style={styles.container}>
      <View style={styles.header}>
        <TouchableOpacity onPress={() => router.back()} style={styles.backButton}>
          <Ionicons name="arrow-back" size={24} color="#fff" />
        </TouchableOpacity>
        <Text style={styles.headerTitle}>User Guide</Text>
        <View style={{ width: 40 }} />
      </View>

      <ScrollView style={styles.content} showsVerticalScrollIndicator={false}>
        {/* Tutorial Video */}
        <View style={styles.videoBlock}>
          <Text style={styles.videoHeading}>Watch: How to Use RouteCast in Minutes</Text>
          <Text style={styles.videoSubtitle}>Plan your drive with weather & hazard foresight.</Text>
          <View style={styles.howtoVideoWrapper}>
            {Platform.OS === 'web' ? (
              <iframe
                src="https://www.youtube.com/embed/Cn4cmvjykEY?start=21&rel=0"
                title="RouteCast Tutorial"
                frameBorder="0"
                loading="lazy"
                allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                allowFullScreen
                style={styles.howtoVideoIframe as any}
              />
            ) : (
              <TouchableOpacity
                style={styles.watchVideoBtn}
                onPress={() => Linking.openURL('https://www.youtube.com/watch?v=Cn4cmvjykEY&t=21s')}
                activeOpacity={0.8}
              >
                <Ionicons name="logo-youtube" size={28} color="#ef4444" />
                <Text style={styles.watchVideoText}>Watch Tutorial on YouTube</Text>
              </TouchableOpacity>
            )}
          </View>
        </View>

        {/* Welcome Banner */}
        <View style={styles.welcomeBanner}>
          <View style={styles.welcomeIconRow}>
            <View style={[styles.welcomeIcon, { backgroundColor: '#eab30820' }]}>
              <Ionicons name="partly-sunny" size={28} color="#eab308" />
            </View>
            <View style={[styles.welcomeIcon, { backgroundColor: '#3b82f620' }]}>
              <Ionicons name="navigate" size={28} color="#3b82f6" />
            </View>
            <View style={[styles.welcomeIcon, { backgroundColor: '#22c55e20' }]}>
              <Ionicons name="shield-checkmark" size={28} color="#22c55e" />
            </View>
          </View>
          <Text style={styles.welcomeTitle}>Welcome to RouteCast</Text>
          <Text style={styles.welcomeSubtitle}>
            Weather-smart route planning for RVers, truckers, and travelers
          </Text>
        </View>

        {/* Quick Stats */}
        <View style={styles.statsRow}>
          <View style={styles.statCard}>
            <Text style={styles.statNumber}>10+</Text>
            <Text style={styles.statLabel}>Boondocker Tools</Text>
          </View>
          <View style={styles.statCard}>
            <Text style={styles.statNumber}>{Platform.OS === 'android' ? '5' : '6'}</Text>
            <Text style={styles.statLabel}>Trucker Tools</Text>
          </View>
          <View style={styles.statCard}>
            <Text style={styles.statNumber}>24/7</Text>
            <Text style={styles.statLabel}>Weather Alerts</Text>
          </View>
        </View>

        {/* Feature Sections */}
        {guideSections.map((section) => (
          <TouchableOpacity
            key={section.id}
            style={styles.sectionCard}
            onPress={() => toggleSection(section.id)}
            activeOpacity={0.7}
          >
            <View style={styles.sectionTop}>
              <View style={[styles.sectionIcon, { backgroundColor: `${section.color}20` }]}>
                <Ionicons name={section.icon as any} size={24} color={section.color} />
              </View>
              <View style={styles.sectionInfo}>
                <Text style={styles.sectionTitle}>{section.title}</Text>
                <Text style={styles.sectionDesc} numberOfLines={expandedSection === section.id ? undefined : 1}>
                  {section.description}
                </Text>
              </View>
              <View style={styles.expandIndicator}>
                <Text style={styles.featureCount}>{shownFeatures(section).length}</Text>
                <Ionicons 
                  name={expandedSection === section.id ? 'chevron-up' : 'chevron-down'} 
                  size={20} 
                  color="#9ca3af" 
                />
              </View>
            </View>

            {expandedSection === section.id && (
              <View style={styles.sectionExpanded}>
                {shownFeatures(section).map((feature, index) => (
                  <View key={index} style={styles.featureItem}>
                    <View style={[styles.featureIcon, { backgroundColor: `${section.color}15` }]}>
                      <Ionicons name={feature.icon as any} size={18} color={section.color} />
                    </View>
                    <View style={styles.featureContent}>
                      <Text style={styles.featureName}>{feature.name}</Text>
                      <Text style={styles.featureDesc}>{feature.description}</Text>
                      {feature.tips && feature.tips.length > 0 && (
                        <View style={styles.tipsBox}>
                          {feature.tips.map((tip, tipIndex) => (
                            <View key={tipIndex} style={styles.tipRow}>
                              <Ionicons name="checkmark-circle" size={14} color="#22c55e" />
                              <Text style={styles.tipText}>{tip}</Text>
                            </View>
                          ))}
                        </View>
                      )}
                    </View>
                  </View>
                ))}
              </View>
            )}
          </TouchableOpacity>
        ))}

        {/* Important Notes */}
        <View style={styles.notesCard}>
          <View style={styles.notesHeader}>
            <Ionicons name="information-circle" size={20} color="#06b6d4" />
            <Text style={styles.notesTitle}>Important Notes</Text>
          </View>
          <View style={styles.noteItem}>
            <Text style={styles.noteText}>• Up to 10 active weather alerts are shown per route</Text>
          </View>
          <View style={styles.noteItem}>
            <Text style={styles.noteText}>• Location services must be enabled for auto-detect features</Text>
          </View>
          <View style={styles.noteItem}>
            <Text style={styles.noteText}>• Push notifications require a one-time permission grant</Text>
          </View>
          <View style={styles.noteItem}>
            <Text style={styles.noteText}>• All features included with your subscription - no paywalls</Text>
          </View>
        </View>

        {/* Pricing */}
        <View style={styles.pricingCard}>
          <View style={styles.pricingHeader}>
            <Ionicons name="diamond" size={24} color="#eab308" />
            <Text style={styles.pricingTitle}>Subscription Plans</Text>
          </View>
          <Text style={styles.pricingSubtitle}>
            All plans include a 7-day free trial with full access to every feature. After the trial ends, your subscription continues automatically unless canceled.
          </Text>
          
          <View style={styles.pricingOptions}>
            <TouchableOpacity style={styles.pricingOption} onPress={() => router.push('/subscription')} activeOpacity={0.75}>
              <Text style={styles.pricingAmount}>$9.99</Text>
              <Text style={styles.pricingPeriod}>per month</Text>
              <Text style={styles.pricingNote}>Billed monthly</Text>
            </TouchableOpacity>
            
            <View style={styles.pricingDivider} />
            
            <TouchableOpacity style={[styles.pricingOption, styles.pricingBest]} onPress={() => router.push('/subscription')} activeOpacity={0.75}>
              <View style={styles.saveBadge}>
                <Text style={styles.saveBadgeText}>SAVE 50%</Text>
              </View>
              <Text style={styles.pricingAmount}>$59.99</Text>
              <Text style={styles.pricingPeriod}>per year</Text>
              <Text style={styles.pricingNote}>Just $5/month</Text>
            </TouchableOpacity>
          </View>
          
          <Text style={styles.pricingFooter}>
            All features included • Cancel anytime
          </Text>
        </View>

        {/* Support */}
        <TouchableOpacity style={styles.supportCard} onPress={() => Linking.openURL('mailto:routecastapp@gmail.com?subject=RouteCast%20Support%20Request')} activeOpacity={0.75}>
          <Ionicons name="help-buoy" size={24} color="#8b5cf6" />
          <View style={styles.supportInfo}>
            <Text style={styles.supportTitle}>Need Help?</Text>
            <Text style={styles.supportText}>
              Contact support for assistance with any feature.
            </Text>
          </View>
        </TouchableOpacity>

        <View style={{ height: 40 }} />
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#0a0a0a',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderBottomColor: '#1f1f1f',
  },
  backButton: {
    width: 40,
    height: 40,
    justifyContent: 'center',
    alignItems: 'center',
  },
  headerTitle: {
    color: '#fff',
    fontSize: 18,
    fontWeight: '600',
  },
  content: {
    flex: 1,
    padding: 16,
  },
  videoBlock: {
    marginBottom: 20,
  },
  videoHeading: {
    color: '#fff',
    fontSize: 20,
    fontWeight: '700',
    marginBottom: 6,
  },
  videoSubtitle: {
    color: '#9ca3af',
    fontSize: 14,
    marginBottom: 12,
  },
  howtoVideoWrapper: {
    position: 'relative',
    paddingBottom: '56.25%',
    height: 0,
    marginBottom: 24,
    borderRadius: 12,
    overflow: 'hidden',
  },
  howtoVideoIframe: {
    position: 'absolute',
    width: '100%',
    height: '100%',
    borderRadius: 12,
    borderWidth: 0,
  },
  watchVideoBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
    backgroundColor: '#1a1a1a',
    borderRadius: 10,
    paddingVertical: 18,
    paddingHorizontal: 20,
    borderWidth: 1,
    borderColor: '#ef444440',
  },
  watchVideoText: {
    color: '#fff',
    fontSize: 15,
    fontWeight: '600',
  },
  welcomeBanner: {
    backgroundColor: '#1a1a2e',
    borderRadius: 16,
    padding: 24,
    alignItems: 'center',
    marginBottom: 16,
    borderWidth: 1,
    borderColor: '#8b5cf620',
  },
  welcomeIconRow: {
    flexDirection: 'row',
    gap: 12,
    marginBottom: 16,
  },
  welcomeIcon: {
    width: 56,
    height: 56,
    borderRadius: 28,
    justifyContent: 'center',
    alignItems: 'center',
  },
  welcomeTitle: {
    color: '#fff',
    fontSize: 22,
    fontWeight: '700',
    marginBottom: 8,
  },
  welcomeSubtitle: {
    color: '#9ca3af',
    fontSize: 14,
    textAlign: 'center',
  },
  statsRow: {
    flexDirection: 'row',
    gap: 10,
    marginBottom: 20,
  },
  statCard: {
    flex: 1,
    backgroundColor: '#1a1a1a',
    borderRadius: 12,
    padding: 14,
    alignItems: 'center',
    borderWidth: 1,
    borderColor: '#27272a',
  },
  statNumber: {
    color: '#eab308',
    fontSize: 22,
    fontWeight: '800',
  },
  statLabel: {
    color: '#9ca3af',
    fontSize: 11,
    marginTop: 4,
    textAlign: 'center',
  },
  sectionCard: {
    backgroundColor: '#1a1a1a',
    borderRadius: 12,
    padding: 16,
    marginBottom: 12,
    borderWidth: 1,
    borderColor: '#27272a',
  },
  sectionTop: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  sectionIcon: {
    width: 48,
    height: 48,
    borderRadius: 12,
    justifyContent: 'center',
    alignItems: 'center',
    marginRight: 12,
  },
  sectionInfo: {
    flex: 1,
  },
  sectionTitle: {
    color: '#fff',
    fontSize: 16,
    fontWeight: '600',
    marginBottom: 4,
  },
  sectionDesc: {
    color: '#9ca3af',
    fontSize: 13,
    lineHeight: 18,
  },
  expandIndicator: {
    alignItems: 'center',
  },
  featureCount: {
    color: '#6b7280',
    fontSize: 12,
    fontWeight: '600',
    marginBottom: 2,
  },
  sectionExpanded: {
    marginTop: 16,
    paddingTop: 16,
    borderTopWidth: 1,
    borderTopColor: '#27272a',
  },
  featureItem: {
    flexDirection: 'row',
    marginBottom: 16,
  },
  featureIcon: {
    width: 36,
    height: 36,
    borderRadius: 10,
    justifyContent: 'center',
    alignItems: 'center',
    marginRight: 12,
  },
  featureContent: {
    flex: 1,
  },
  featureName: {
    color: '#fff',
    fontSize: 15,
    fontWeight: '600',
    marginBottom: 4,
  },
  featureDesc: {
    color: '#a1a1aa',
    fontSize: 13,
    lineHeight: 19,
  },
  tipsBox: {
    marginTop: 10,
    backgroundColor: '#0d2818',
    borderRadius: 8,
    padding: 10,
    borderWidth: 1,
    borderColor: '#22c55e20',
  },
  tipRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    marginBottom: 6,
    gap: 6,
  },
  tipText: {
    color: '#86efac',
    fontSize: 12,
    flex: 1,
    lineHeight: 16,
  },
  notesCard: {
    backgroundColor: '#0c1929',
    borderRadius: 12,
    padding: 16,
    marginTop: 8,
    marginBottom: 12,
    borderWidth: 1,
    borderColor: '#06b6d420',
  },
  notesHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginBottom: 12,
  },
  notesTitle: {
    color: '#06b6d4',
    fontSize: 15,
    fontWeight: '600',
  },
  noteItem: {
    marginBottom: 8,
  },
  noteText: {
    color: '#94a3b8',
    fontSize: 13,
    lineHeight: 18,
  },
  pricingCard: {
    backgroundColor: '#1a1a1a',
    borderRadius: 12,
    padding: 20,
    marginBottom: 12,
    borderWidth: 1,
    borderColor: '#eab30830',
  },
  pricingHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    marginBottom: 4,
  },
  pricingTitle: {
    color: '#fff',
    fontSize: 18,
    fontWeight: '700',
  },
  pricingSubtitle: {
    color: '#22c55e',
    fontSize: 14,
    fontWeight: '600',
    marginBottom: 16,
  },
  pricingOptions: {
    flexDirection: 'row',
    gap: 12,
    marginBottom: 16,
  },
  pricingOption: {
    flex: 1,
    backgroundColor: '#27272a',
    borderRadius: 12,
    padding: 16,
    alignItems: 'center',
  },
  pricingBest: {
    backgroundColor: '#1c1917',
    borderWidth: 2,
    borderColor: '#eab308',
  },
  saveBadge: {
    position: 'absolute',
    top: -10,
    backgroundColor: '#eab308',
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 10,
  },
  saveBadgeText: {
    color: '#000',
    fontSize: 11,
    fontWeight: '800',
  },
  pricingAmount: {
    color: '#fff',
    fontSize: 28,
    fontWeight: '800',
    marginTop: 8,
  },
  pricingPeriod: {
    color: '#9ca3af',
    fontSize: 13,
    marginTop: 2,
  },
  pricingNote: {
    color: '#6b7280',
    fontSize: 12,
    marginTop: 6,
  },
  pricingDivider: {
    width: 1,
    backgroundColor: '#374151',
  },
  pricingFooter: {
    color: '#6b7280',
    fontSize: 12,
    textAlign: 'center',
  },
  supportCard: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#1a1a2e',
    borderRadius: 12,
    padding: 16,
    gap: 12,
    borderWidth: 1,
    borderColor: '#8b5cf620',
  },
  supportInfo: {
    flex: 1,
  },
  supportTitle: {
    color: '#fff',
    fontSize: 15,
    fontWeight: '600',
    marginBottom: 4,
  },
  supportText: {
    color: '#9ca3af',
    fontSize: 13,
  },
});
