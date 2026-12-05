/**
 * Proof that "View Recommended Route Map" renders ONE route and contains NO numbered route
 * selectors — per the explicit requirement: no other route lines, no numbered buttons
 * 1/2/3/4, no route-selection controls, no multiple colored routes.
 */
import { generateRecommendedRouteMapHtml } from '../app/utils/routeComparisonMapHtml';
import { RouteOption, RouteWeatherRisk } from '../app/utils/routeComparison';

function makeRiskWithHazards(hazards: any[] = []): RouteWeatherRisk {
  return {
    route_index: 0,
    distance_miles: 219,
    duration_minutes: 258,
    risk_score: 80,
    risk_level: 'low',
    hazard_count: hazards.length,
    severe_weather: false,
    worst_road_condition: null,
    vehicle_restriction_checked: true,
    vehicle_restriction_blocked: false,
    uncertain: false,
    uncertainty_reason: null,
    eta_adjusted: false,
    forecast_horizon_limited: false,
    summary: '',
    hazard_exposures: hazards,
  };
}

function makeOption(index: number, geometry: string, risk: RouteWeatherRisk | null = null): RouteOption {
  return {
    index,
    label: 'Recommended Route',
    routeGeometry: geometry,
    distanceMiles: 219,
    durationMinutes: 258,
    addedDistanceMiles: index === 0 ? null : 5,
    addedDurationMinutes: index === 0 ? null : 10,
    risk,
    badge: { kind: 'none' },
    generationMethod: index === 0 ? 'primary' : 'mapbox_alternative',
  };
}

describe('generateRecommendedRouteMapHtml — ONE route only, no selection UI', () => {
  // Tampa -> Key West style encoded polyline fixture (same technique as RouteComparisonMap.test.tsx)
  const encoded = '_p~iF~ps|U_ulLnnqC_mqNvxq`@';
  const recommended = makeOption(2, encoded); // the recommended one could be any index, e.g. Route 3

  it('embeds exactly ONE route object (not an array of alternatives)', () => {
    const html = generateRecommendedRouteMapHtml(recommended, 5);
    // The single-route payload is a plain object (`var route = {...}`), never an array of routes.
    expect(html).toMatch(/var route = \{/);
    expect(html).not.toMatch(/var routes = \[/);
  });

  it('contains NO numbered route-pill markers (no "route-pill" class, no label text 1/2/3/4)', () => {
    const html = generateRecommendedRouteMapHtml(recommended, 5);
    expect(html).not.toContain('route-pill');
    expect(html).not.toMatch(/html:\s*'<div class="route-pill"/);
  });

  it('contains NO tap-to-select hit areas, click handlers, or selection postMessage machinery', () => {
    const html = generateRecommendedRouteMapHtml(recommended, 5);
    expect(html).not.toContain('selectRoute');
    expect(html).not.toContain('ReactNativeWebView.postMessage');
    expect(html).not.toContain('window.__selectRoute');
    expect(html).not.toContain("line.on('click'");
    expect(html).not.toContain('hitArea');
  });

  it('draws exactly one polyline (no per-route color array, no faded/alternate-route styling)', () => {
    const html = generateRecommendedRouteMapHtml(recommended, 5);
    const polylineMatches = html.match(/L\.polyline\(/g) || [];
    expect(polylineMatches).toHaveLength(1); // only the one recommended-route line, no hit-area line either
    expect(html).not.toContain('isSelected ? 7 : 4'); // no bold-vs-faded multi-route weight logic
  });

  it('includes start (A) and end (B) markers for the recommended route', () => {
    const html = generateRecommendedRouteMapHtml(recommended, 5);
    expect(html).toContain('>A</div>');
    expect(html).toContain('>B</div>');
  });

  it('still reuses the same de-emphasized general NWS warnings WMS layer as the Compare Routes map', () => {
    const html = generateRecommendedRouteMapHtml(recommended, 5);
    expect(html).toContain('mesonet.agron.iastate.edu/cgi-bin/wms/us/wwa.cgi');
    expect(html).toContain("layers: 'warnings_c'");
    expect(html).toContain('opacity: 0.25'); // de-emphasized, never implying every colored area is confirmed relevant
  });

  it('embeds confirmed-on-route hazard geometry for the recommended route, same validated technique as the Compare Routes map', () => {
    const poly = { type: 'Polygon', coordinates: [[[-80, 30], [-80, 31], [-79, 31], [-79, 30], [-80, 30]]] };
    const hazardRisk = makeRiskWithHazards([
      { alert_id: 'a1', event: 'Flood Warning', severity: 'Severe', exposure_miles: 5, exposure_minutes: 10, exposure_method: 'polygon_intersection', entry_mile: 1, temporally_relevant: true, shared_with_all_routes: false, weight: 1, geometry: poly },
    ]);
    const html = generateRecommendedRouteMapHtml(makeOption(2, encoded, hazardRisk), 5);
    expect(html).toContain('"type":"Polygon"');
    expect(html).toContain('interactive: false'); // never intercepts a tap, never implies the road itself is flooded
  });

  it('renders normally with no hazard overlay when the recommended route has none', () => {
    const html = generateRecommendedRouteMapHtml(makeOption(0, encoded, null), 5);
    expect(html).toContain('<div id="map">');
    expect(html).toContain('"hazards":[]');
  });

  it('never crashes when the route has no decodable geometry', () => {
    const html = generateRecommendedRouteMapHtml(makeOption(0, ''), 5);
    expect(html).toContain('<div id="map">');
  });
});
