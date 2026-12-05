import { generateRouteComparisonMapHtml } from '../app/utils/routeComparisonMapHtml';
import { RouteOption, RouteWeatherRisk } from '../app/utils/routeComparison';

function makeRiskWithHazards(hazards: Partial<RouteWeatherRisk['hazard_exposures']> = []): RouteWeatherRisk {
  return {
    route_index: 0,
    distance_miles: 100,
    duration_minutes: 120,
    risk_score: 80,
    risk_level: 'low',
    hazard_count: (hazards as any[]).length,
    severe_weather: false,
    worst_road_condition: null,
    vehicle_restriction_checked: true,
    vehicle_restriction_blocked: false,
    uncertain: false,
    uncertainty_reason: null,
    eta_adjusted: false,
    forecast_horizon_limited: false,
    summary: '',
    hazard_exposures: hazards as any,
  };
}

function makeOption(index: number, geometry: string, risk: RouteWeatherRisk | null = null): RouteOption {
  return {
    index,
    label: index === 0 ? 'Current Route' : `Route ${index + 1}`,
    routeGeometry: geometry,
    distanceMiles: 100,
    durationMinutes: 120,
    addedDistanceMiles: index === 0 ? null : 5,
    addedDurationMinutes: index === 0 ? null : 10,
    risk,
    badge: { kind: 'none' },
    generationMethod: index === 0 ? 'primary' : 'mapbox_alternative',
  };
}

describe('generateRouteComparisonMapHtml', () => {
  const encoded = '_p~iF~ps|U_ulLnnqC_mqNvxq`@';
  const routes = [makeOption(0, encoded), makeOption(1, encoded), makeOption(2, encoded)];

  it('embeds a distinct color for each route', () => {
    const html = generateRouteComparisonMapHtml(routes, 0, 5);
    expect(html).toContain('#2563eb');
    expect(html).toContain('#f97316');
    expect(html).toContain('#a855f7');
  });

  it('reuses the existing NWS watch/warning/advisory WMS layer used by the radar map', () => {
    const html = generateRouteComparisonMapHtml(routes, 0, 5);
    expect(html).toContain('mesonet.agron.iastate.edu/cgi-bin/wms/us/wwa.cgi');
    expect(html).toContain("layers: 'warnings_c'");
  });

  it('exposes a window.__selectRoute hook so selection can update without reloading the map', () => {
    const html = generateRouteComparisonMapHtml(routes, 0, 5);
    expect(html).toContain('window.__selectRoute');
  });

  it('posts a selectRoute message back to React Native when a route line is tapped, so map taps can select the matching card', () => {
    const html = generateRouteComparisonMapHtml(routes, 0, 5);
    expect(html).toContain('ReactNativeWebView.postMessage');
    expect(html).toContain("type: 'selectRoute'");
    expect(html).toContain("line.on('click'");
  });

  it('does not crash and renders a usable map when only the primary route is present', () => {
    const html = generateRouteComparisonMapHtml([makeOption(0, encoded)], 0, 5);
    expect(html).toContain('<div id="map">');
    expect(html).toContain('#2563eb');
  });

  it('embeds a distinct 4th color for the full primary + 3-alternates set', () => {
    const fourRoutes = [makeOption(0, encoded), makeOption(1, encoded), makeOption(2, encoded), makeOption(3, encoded)];
    const html = generateRouteComparisonMapHtml(fourRoutes, 0, 5);
    expect(html).toContain('#2563eb');
    expect(html).toContain('#f97316');
    expect(html).toContain('#a855f7');
    expect(html).toContain('#14b8a6');
  });
});

describe('generateRouteComparisonMapHtml — hazard polygon overlay', () => {
  const encoded = '_p~iF~ps|U_ulLnnqC_mqNvxq`@';
  const poly = { type: 'Polygon', coordinates: [[[-80, 30], [-80, 31], [-79, 31], [-79, 30], [-80, 30]]] };
  const hazardRisk = makeRiskWithHazards([
    { alert_id: 'a1', event: 'Flood Warning', severity: 'Severe', exposure_miles: 5, exposure_minutes: 10, exposure_method: 'polygon_intersection', entry_mile: 1, temporally_relevant: true, shared_with_all_routes: false, weight: 1, geometry: poly },
  ] as any);

  it('embeds the confirmed-on-route hazard geometry into the routes payload', () => {
    const html = generateRouteComparisonMapHtml([makeOption(0, encoded, hazardRisk)], 0, 5);
    expect(html).toContain('"type":"Polygon"');
    expect(html).toContain('hazards');
  });

  it('renders hazard polygons as translucent and non-interactive, so they never obscure or intercept taps on the route line', () => {
    const html = generateRouteComparisonMapHtml([makeOption(0, encoded, hazardRisk)], 0, 5);
    expect(html).toContain('fillOpacity: 0.18');
    expect(html).toContain('interactive: false');
  });

  it('adds the hazard layer group to the map BEFORE the route lines, so lines always render on top', () => {
    const html = generateRouteComparisonMapHtml([makeOption(0, encoded, hazardRisk)], 0, 5);
    const hazardGroupIndex = html.indexOf('hazardLayerGroup = L.layerGroup()');
    const lineLoopIndex = html.indexOf('routes.forEach(function (r, i)');
    expect(hazardGroupIndex).toBeGreaterThan(-1);
    expect(lineLoopIndex).toBeGreaterThan(-1);
    expect(hazardGroupIndex).toBeLessThan(lineLoopIndex);
  });

  it('re-renders hazard polygons for the newly selected route inside window.__selectRoute, so switching routes updates them immediately', () => {
    const html = generateRouteComparisonMapHtml([makeOption(0, encoded, hazardRisk)], 0, 5);
    const selectRouteFnIndex = html.indexOf('window.__selectRoute = function (idx)');
    const renderCallInsideIndex = html.indexOf('renderHazardsForSelected(idx);', selectRouteFnIndex);
    expect(selectRouteFnIndex).toBeGreaterThan(-1);
    expect(renderCallInsideIndex).toBeGreaterThan(selectRouteFnIndex);
  });

  it('renders normally with no hazard layer content when the route has no geometry-bearing hazards', () => {
    const html = generateRouteComparisonMapHtml([makeOption(0, encoded, null)], 0, 5);
    expect(html).toContain('<div id="map">');
    expect(html).toContain('"hazards":[]');
  });

  it('never crashes map generation when risk data is entirely absent (SMART_REROUTE_ENABLED off)', () => {
    const html = generateRouteComparisonMapHtml([makeOption(0, encoded, null), makeOption(1, encoded, null)], 0, 5);
    expect(html).toContain('<div id="map">');
  });
});
