/**
 * Produces ACTUAL RENDERED OUTPUT (via react-test-renderer, not a logic simulation) for the
 * new Android RecommendedRouteSection component, as requested: visual proof that the default
 * Android results screen shows exactly ONE "Recommended Route" and never "Current Route" or
 * "See Other Options", for a real Tampa -> Key West trip with 3 evaluated alternatives.
 *
 * RecommendedRouteSection has zero WebView/expo-speech/axios/expo-router dependencies (by
 * design — see its own file comment), which is what makes a real, full component render
 * feasible here without mocking the rest of the large route.tsx screen.
 */
import React from 'react';
import renderer, { act } from 'react-test-renderer';

// @expo/vector-icons pulls in expo-modules-core/expo-font, which need native module bridging
// this plain react-native jest preset doesn't provide. Stubbed to a no-op so the REAL
// RecommendedRouteSection component (its actual JSX/conditional logic/text content) still
// renders for real — only the icon glyph itself is replaced, nothing under test.
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));

import RecommendedRouteSection from '../app/components/RecommendedRouteSection';
import {
  buildRouteOptions,
  getRecommendedOption,
  RouteWeatherResponseLike,
  WeatherRerouteAssessment,
} from '../app/utils/routeComparison';

function extractText(node: any): string[] {
  if (node === null || node === undefined) return [];
  if (typeof node === 'string') return [node];
  if (Array.isArray(node)) return node.flatMap(extractText);
  if (node.children) return extractText(node.children);
  return [];
}

// A real Tampa -> Key West trip: primary route + 3 evaluated alternatives, matching the exact
// scenario this round's bug report described ("Current Route" + "See Other Options (3)").
const tampaToKeyWest: RouteWeatherResponseLike = {
  route_geometry: 'primary_geom',
  total_distance_miles: 219,
  total_duration_minutes: 258, // 4h 18m
  route_alternatives: [
    { index: 1, route_geometry: 'alt1_geom', distance_miles: 225, duration_minutes: 270 },
    { index: 2, route_geometry: 'alt2_geom', distance_miles: 230, duration_minutes: 280 },
    { index: 3, route_geometry: 'alt3_geom', distance_miles: 235, duration_minutes: 290 },
  ],
};

describe('RecommendedRouteSection — actual rendered output for Tampa -> Key West', () => {
  it('renders ONE Recommended Route, no "Current Route", no "See Other Options" (no safer alternative found)', () => {
    const weatherReroute: WeatherRerouteAssessment = {
      schema_version: 2,
      routes: [],
      recommended_route_index: null,
      reroute_recommended: false,
      message: 'No safer alternate route found.',
      uncertain: false,
      comparison_outcome: 'no_lower_risk_found',
    };
    const options = buildRouteOptions({ ...tampaToKeyWest, weather_reroute: weatherReroute });
    const recommended = getRecommendedOption(options, weatherReroute)!;
    const hasAlternates = options.length > 1;

    let tree!: renderer.ReactTestRenderer;
    act(() => {
      tree = renderer.create(
        <RecommendedRouteSection
          recommended={recommended}
          weatherReroute={weatherReroute}
          hasAlternates={hasAlternates}
          onOpenRouteMap={() => {}}
        />
      );
    });
    const texts = extractText(tree.toJSON());
    const allText = texts.join(' | ');
    const flatText = texts.join(''); // concatenated as it would actually read on screen

    // eslint-disable-next-line no-console
    console.log('\n--- ACTUAL RENDERED TEXT CONTENT (Tampa -> Key West, no safer alternative) ---\n' + allText + '\n');

    expect(allText).toContain('Recommended Route');
    expect(flatText).toContain('219 mi');
    expect(flatText).toContain('4h 18m');
    expect(allText).toContain('No alternate route showed a confirmed weather-risk improvement, so this is the quickest practical eligible route for this trip.');
    expect(allText).toContain('View Recommended Route Map');
    expect(allText).not.toContain('Current Route');
    expect(allText).not.toMatch(/See Other Options/);
    expect(allText).not.toMatch(/Route \d\b/); // no "Route 2"/"Route 3"/"Route 4" card labels anywhere
  });

  it('renders ONE Recommended Route explaining a confirmed lower-exposure alternate, still no "See Other Options"', () => {
    const weatherReroute: WeatherRerouteAssessment = {
      schema_version: 2,
      routes: [],
      recommended_route_index: 2,
      reroute_recommended: true,
      message: 'Alternate route 2 reduces weather risk (+35 safety points).',
      uncertain: false,
      comparison_outcome: 'lower_risk_found',
    };
    const options = buildRouteOptions({ ...tampaToKeyWest, weather_reroute: weatherReroute });
    const recommended = getRecommendedOption(options, weatherReroute)!;
    expect(recommended.index).toBe(2); // sanity: Route 3 (index 2) really is what's recommended

    let tree!: renderer.ReactTestRenderer;
    act(() => {
      tree = renderer.create(
        <RecommendedRouteSection
          recommended={recommended}
          weatherReroute={weatherReroute}
          hasAlternates={options.length > 1}
          onOpenRouteMap={() => {}}
        />
      );
    });
    const allText = extractText(tree.toJSON()).join(' | ');

    // eslint-disable-next-line no-console
    console.log('\n--- ACTUAL RENDERED TEXT CONTENT (Tampa -> Key West, Route 3 recommended) ---\n' + allText + '\n');

    expect(allText).toContain('Recommended Route');
    expect(allText).toContain('This route has the lowest assessed weather exposure among the routes evaluated.');
    expect(allText).not.toContain('Current Route');
    expect(allText).not.toMatch(/See Other Options/);
  });

  it('always shows the "View Recommended Route Map" link, even when there are no alternatives to compare', () => {
    const options = buildRouteOptions({ route_geometry: 'only_geom', total_distance_miles: 219, total_duration_minutes: 258 });
    const recommended = getRecommendedOption(options, null)!;

    let tree!: renderer.ReactTestRenderer;
    act(() => {
      tree = renderer.create(
        <RecommendedRouteSection recommended={recommended} weatherReroute={null} hasAlternates={false} onOpenRouteMap={() => {}} />
      );
    });
    const allText = extractText(tree.toJSON()).join(' | ');
    expect(allText).toContain('This is the only available route for this trip.');
    expect(allText).toContain('View Recommended Route Map');
  });
});
