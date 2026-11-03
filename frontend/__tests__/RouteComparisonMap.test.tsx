import { generateRouteComparisonMapHtml } from '../app/utils/routeComparisonMapHtml';
import { RouteOption } from '../app/utils/routeComparison';

function makeOption(index: number, geometry: string): RouteOption {
  return {
    index,
    label: index === 0 ? 'Current Route' : `Route ${index + 1}`,
    routeGeometry: geometry,
    distanceMiles: 100,
    durationMinutes: 120,
    addedDistanceMiles: index === 0 ? null : 5,
    addedDurationMinutes: index === 0 ? null : 10,
    risk: null,
    badge: { kind: 'none' },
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
