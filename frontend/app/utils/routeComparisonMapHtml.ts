import { decodePolyline } from './polyline';
import { ROUTE_COLORS, RouteOption, getRouteHazardPolygons } from './routeComparison';

/**
 * Generates the Compare Routes map HTML (Leaflet inside a WebView, same technique as the
 * existing radar map in route.tsx). Kept dependency-free of react-native/react-native-webview
 * so it is directly unit-testable; RouteComparisonMap.tsx is the thin RN wrapper around it.
 * Only ever rendered on Android (the entry point is gated), so there is no iOS tile branch.
 */
export function generateRouteComparisonMapHtml(routes: RouteOption[], selectedIndex: number, polylinePrecision: number = 6): string {
  const decoded = routes.map((r) => decodePolyline(r.routeGeometry, polylinePrecision));
  const allPoints = decoded.flat();
  const centerLat = allPoints.length ? allPoints[Math.floor(allPoints.length / 2)][0] : 39.8283;
  const centerLon = allPoints.length ? allPoints[Math.floor(allPoints.length / 2)][1] : -98.5795;

  const routesJson = JSON.stringify(
    routes.map((r, i) => ({
      coords: decoded[i],
      color: ROUTE_COLORS[i] || '#6b7280',
      label: String(i + 1),
      index: r.index,
      // Confirmed-on-route hazard polygons only (never zone-only/unconfirmed ones) — see
      // getRouteHazardPolygons. Missing/invalid geometry is already filtered out there, so
      // the map never needs to validate GeoJSON itself; an empty list here just means no
      // polygon is drawn for this route, the map still renders normally either way.
      hazards: getRouteHazardPolygons(r.risk),
    }))
  );

  return `
    <!DOCTYPE html>
    <html>
    <head>
      <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no">
      <link rel="stylesheet" href="https://unpkg.com/leaflet@1.9.4/dist/leaflet.css" />
      <script src="https://unpkg.com/leaflet@1.9.4/dist/leaflet.js"></script>
      <style>
        * { margin: 0; padding: 0; box-sizing: border-box; }
        html, body { width: 100%; height: 100%; background: #f0f0f0; }
        #map { width: 100%; height: 100%; }
        .route-pill {
          display: flex; align-items: center; justify-content: center;
          width: 26px; height: 26px; border-radius: 13px;
          color: #fff; font-weight: 700; font-size: 13px;
          border: 2px solid #fff; box-shadow: 0 1px 4px rgba(0,0,0,0.4);
        }
        .leaflet-control-zoom { display: none !important; }
      </style>
    </head>
    <body>
      <div id="map"></div>
      <script>
        var routes = ${routesJson};
        var selected = ${selectedIndex};
        var map = L.map('map', { zoomControl: false, attributionControl: false }).setView([${centerLat}, ${centerLon}], 6);

        L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}', {
          maxZoom: 19
        }).addTo(map);
        L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Reference/MapServer/tile/{z}/{y}/{x}', {
          maxZoom: 19, zIndex: 650
        }).addTo(map);

        // Reuses the same IEM NWS watch/warning/advisory WMS layer the radar map already
        // uses (frontend/app/route.tsx generateRadarMapHtml) — radar code itself is untouched.
        // Kept at low opacity here (unlike the radar map) so it reads as general regional
        // context only — the confirmed, route-relevant hazard polygons below (hazardLayerGroup,
        // drawn in solid red) are the only ones meant to look "relevant to your trip."
        L.tileLayer.wms('https://mesonet.agron.iastate.edu/cgi-bin/wms/us/wwa.cgi', {
          layers: 'warnings_c', format: 'image/png', transparent: true, version: '1.3.0', opacity: 0.25, zIndex: 400
        }).addTo(map);

        // Added to the map BEFORE the route lines below, so — within Leaflet's default
        // overlay pane — the translucent hazard polygons always render underneath the
        // route lines and never visually cover/obscure them. Not interactive (never
        // intercepts a tap meant for a route line/marker).
        var hazardLayerGroup = L.layerGroup().addTo(map);

        function renderHazardsForSelected(idx) {
          hazardLayerGroup.clearLayers();
          var route = routes[idx];
          if (!route || !route.hazards) return;
          route.hazards.forEach(function (h) {
            try {
              L.geoJSON(h.geometry, {
                interactive: false,
                style: { color: '#dc2626', weight: 1.5, opacity: 0.6, fillColor: '#dc2626', fillOpacity: 0.18 },
              }).addTo(hazardLayerGroup);
            } catch (e) {
              // Malformed geometry must never break the map — already validated server-side,
              // but this is a last-resort guard against any (geometry present, route still usable).
            }
          });
        }

        var lines = [];
        var bounds = [];
        routes.forEach(function (r, i) {
          var isSelected = i === selected;
          var line = L.polyline(r.coords, {
            color: r.color,
            weight: isSelected ? 7 : 4,
            opacity: isSelected ? 1.0 : 0.55,
          }).addTo(map);
          // Wider invisible line on top makes the route easier to tap without changing
          // how the visible line looks — tapping either selects the same route.
          var hitArea = L.polyline(r.coords, { color: '#000', opacity: 0, weight: 24 }).addTo(map);
          var selectThisRoute = function () {
            if (window.ReactNativeWebView && window.ReactNativeWebView.postMessage) {
              window.ReactNativeWebView.postMessage(JSON.stringify({ type: 'selectRoute', index: i }));
            }
          };
          line.on('click', selectThisRoute);
          hitArea.on('click', selectThisRoute);
          lines.push(line);
          r.coords.forEach(function (c) { bounds.push(c); });

          if (r.coords.length > 0) {
            var mid = r.coords[Math.floor(r.coords.length / 2)];
            L.marker(mid, {
              icon: L.divIcon({
                className: '',
                html: '<div class="route-pill" style="background:' + r.color + '">' + r.label + '</div>',
                iconSize: [26, 26],
              })
            }).addTo(map).on('click', selectThisRoute);
          }
        });

        renderHazardsForSelected(selected);

        if (bounds.length > 0) { map.fitBounds(bounds, { padding: [30, 30] }); }

        // Called from React Native via injectJavaScript when the user taps a different
        // route card, so selection updates without reloading/re-centering the map.
        window.__selectRoute = function (idx) {
          lines.forEach(function (line, i) {
            var isSelected = i === idx;
            line.setStyle({ weight: isSelected ? 7 : 4, opacity: isSelected ? 1.0 : 0.55 });
            if (isSelected) line.bringToFront();
          });
          renderHazardsForSelected(idx);
        };
      </script>
    </body>
    </html>
  `;
}

/**
 * Generates the "View Recommended Route Map" HTML — ONE route only, no numbered pills, no
 * tap-to-select hit areas, no alternate-route lines or colors, no selection sync. Reuses the
 * exact same tile layers, de-emphasized general-warnings WMS layer, and confirmed-on-route
 * hazard-polygon rendering technique as generateRouteComparisonMapHtml above (same visual
 * language, same "never implies geographic overlap is a confirmed road condition" guarantee)
 * — only the selection/multi-route machinery is omitted. Adds start (A) and end (B) markers
 * at the route's own first/last decoded points, since this view has no other route to imply
 * origin/destination from.
 */
export function generateRecommendedRouteMapHtml(route: RouteOption, polylinePrecision: number = 6): string {
  const coords = decodePolyline(route.routeGeometry, polylinePrecision);
  const centerLat = coords.length ? coords[Math.floor(coords.length / 2)][0] : 39.8283;
  const centerLon = coords.length ? coords[Math.floor(coords.length / 2)][1] : -98.5795;
  const start = coords.length ? coords[0] : null;
  const end = coords.length ? coords[coords.length - 1] : null;

  const routeJson = JSON.stringify({ coords, color: ROUTE_COLORS[0], hazards: getRouteHazardPolygons(route.risk) });
  const startJson = JSON.stringify(start);
  const endJson = JSON.stringify(end);

  return `
    <!DOCTYPE html>
    <html>
    <head>
      <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no">
      <link rel="stylesheet" href="https://unpkg.com/leaflet@1.9.4/dist/leaflet.css" />
      <script src="https://unpkg.com/leaflet@1.9.4/dist/leaflet.js"></script>
      <style>
        * { margin: 0; padding: 0; box-sizing: border-box; }
        html, body { width: 100%; height: 100%; background: #f0f0f0; }
        #map { width: 100%; height: 100%; }
        .endpoint-pin {
          display: flex; align-items: center; justify-content: center;
          width: 22px; height: 22px; border-radius: 11px;
          color: #fff; font-weight: 700; font-size: 12px;
          border: 2px solid #fff; box-shadow: 0 1px 4px rgba(0,0,0,0.4);
        }
        .leaflet-control-zoom { display: none !important; }
      </style>
    </head>
    <body>
      <div id="map"></div>
      <script>
        var route = ${routeJson};
        var start = ${startJson};
        var end = ${endJson};
        var map = L.map('map', { zoomControl: false, attributionControl: false }).setView([${centerLat}, ${centerLon}], 6);

        L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}', {
          maxZoom: 19
        }).addTo(map);
        L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Reference/MapServer/tile/{z}/{y}/{x}', {
          maxZoom: 19, zIndex: 650
        }).addTo(map);

        // Same de-emphasized general NWS warnings layer as the Compare Routes map — background
        // regional context only, never implying every colored area affects this specific road.
        L.tileLayer.wms('https://mesonet.agron.iastate.edu/cgi-bin/wms/us/wwa.cgi', {
          layers: 'warnings_c', format: 'image/png', transparent: true, version: '1.3.0', opacity: 0.25, zIndex: 400
        }).addTo(map);

        // Confirmed-on-route hazard polygons only (never zone-only/unconfirmed ones) — added
        // before the route line so it never visually covers it. A polygon here means the route
        // crosses a real NWS warning area; it is never a claim that the road itself is flooded
        // or impassable.
        var hazardLayerGroup = L.layerGroup().addTo(map);
        route.hazards.forEach(function (h) {
          try {
            L.geoJSON(h.geometry, {
              interactive: false,
              style: { color: '#dc2626', weight: 1.5, opacity: 0.6, fillColor: '#dc2626', fillOpacity: 0.18 },
            }).addTo(hazardLayerGroup);
          } catch (e) {
            // Malformed geometry must never break the map — already validated server-side.
          }
        });

        // The ONE recommended route — no numbered marker, no tap-to-select, no alternate lines.
        var bounds = [];
        if (route.coords.length > 0) {
          L.polyline(route.coords, { color: route.color, weight: 6, opacity: 1.0 }).addTo(map);
          route.coords.forEach(function (c) { bounds.push(c); });
        }

        if (start) {
          L.marker(start, {
            icon: L.divIcon({ className: '', html: '<div class="endpoint-pin" style="background:#16a34a">A</div>', iconSize: [22, 22] }),
          }).addTo(map);
        }
        if (end) {
          L.marker(end, {
            icon: L.divIcon({ className: '', html: '<div class="endpoint-pin" style="background:#dc2626">B</div>', iconSize: [22, 22] }),
          }).addTo(map);
        }

        if (bounds.length > 0) { map.fitBounds(bounds, { padding: [30, 30] }); }
      </script>
    </body>
    </html>
  `;
}

