"""Private GA4 realtime city map. Coordinates are approximate city centers."""
import html
import json
import math
import re
import unicodedata
from collections import defaultdict
from datetime import datetime, timezone
from functools import lru_cache
from pathlib import Path
from threading import Lock
from time import monotonic

from ga4_reports import property_id

# Natural Earth via world-atlas (public domain). Equirectangular coordinates:
# x = 360 + 2 * longitude, y = 170 - 2 * latitude.
WORLD = json.loads(Path(__file__).with_name("world_paths.json").read_text())
LOCK = Lock()
CACHE = {}
UNKNOWN = {"", "(not set)", "(other)", "unknown"}


def normalized(value):
    return "".join(c for c in unicodedata.normalize("NFKD", value.casefold())
                   if not unicodedata.combining(c)).strip()


@lru_cache(maxsize=1)
def city_index():
    """Offline GeoNames lookup. Never send visitor locations to a third party."""
    import geonamescache
    index = defaultdict(list)
    for city in geonamescache.GeonamesCache(min_city_population=1000).get_cities().values():
        key = (city["countrycode"].upper(), normalized(city["name"]))
        index[key].append((float(city["latitude"]), float(city["longitude"]),
                           city.get("admin1code", "")))
    return index


def city_point(country_code, city, index):
    if normalized(city) in UNKNOWN:
        return None
    candidates = index.get((country_code.upper(), normalized(city)), [])
    # GA cityId is not a GeoNames ID. Never guess between same-name cities.
    if len(candidates) != 1:
        return None
    lat, lon, region = candidates[0]
    if not (math.isfinite(lat) and math.isfinite(lon) and -90 <= lat <= 90 and -180 <= lon <= 180):
        return None
    return 360 + 2 * lon, 170 - 2 * lat, region


def realtime_locations():
    prop = property_id("hildreth-technology")
    if not prop:
        return None
    with LOCK:
        cached = CACHE.get(prop)
        if cached and monotonic() - cached[0] < 55:
            return cached[1]
        from google.analytics.data_v1beta import BetaAnalyticsDataClient
        from google.analytics.data_v1beta.types import Dimension, Metric, MetricAggregation, RunRealtimeReportRequest
        import google.auth

        credentials, _ = google.auth.default(scopes=["https://www.googleapis.com/auth/analytics.readonly"])
        client = BetaAnalyticsDataClient(credentials=credentials)
        response = client.run_realtime_report(
            RunRealtimeReportRequest(
                property=f"properties/{prop}",
                dimensions=[Dimension(name=name) for name in ("countryId", "country", "cityId", "city")],
                metrics=[Metric(name="activeUsers")],
                metric_aggregations=[MetricAggregation.TOTAL],
                limit=300,
            ),
            timeout=8,
        )
        rows = []
        for row in response.rows:
            code, country, city_id, city = (v.value for v in row.dimension_values)
            count = int(row.metric_values[0].value)
            if count > 0:
                rows.append((code, country, city_id, city, count))
        total = int(response.totals[0].metric_values[0].value) if response.totals else None
        # Do not sum per-city distinct-user counts: visitors may appear in multiple rows.
        if total is None:
            try:
                overall = client.run_realtime_report(
                    RunRealtimeReportRequest(property=f"properties/{prop}",
                                             metrics=[Metric(name="activeUsers")]),
                    timeout=8,
                )
                if overall.rows:
                    total = int(overall.rows[0].metric_values[0].value)
            except Exception:
                pass
        result = rows, total, datetime.now(timezone.utc), response.row_count > 300
        CACHE[prop] = monotonic(), result
        return result


@lru_cache(maxsize=1)
def basemap():
    """Unwrap antimeridian rings so Fiji/Russia do not draw across the world."""
    paths = []
    for code, _, outline in WORLD:
        if code == "AQ":
            continue
        for ring in re.findall(r"M([^MZ]+)Z", outline):
            points = [(float(x), float(y)) for x, y in re.findall(r"(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)", ring)]
            if len(points) < 3:
                continue
            unwrapped = [points[0]]
            for x, y in points[1:]:
                previous = unwrapped[-1][0]
                x += 720 * round((previous - x) / 720)
                unwrapped.append((x, y))
            if abs(unwrapped[-1][0] - unwrapped[0][0]) > 360:
                continue
            d = "M" + " ".join(f"{x:g},{y:g}" for x, y in unwrapped) + "Z"
            paths.append(f'<path d="{d}"/>')
            if min(x for x, _ in unwrapped) < 0:
                paths.append(f'<path d="{d}" transform="translate(720 0)"/>')
            if max(x for x, _ in unwrapped) > 720:
                paths.append(f'<path d="{d}" transform="translate(-720 0)"/>')
    return "".join(paths)


def viewport(points, view):
    if view == "world" or not points:
        return 0, 0, 720, 292
    xs, ys = zip(*points)
    # Leave room for markers and count labels; zoom in to a regional view.
    width = min(720, max(56, max(xs) - min(xs) + 26, (max(ys) - min(ys) + 26) * 720 / 292))
    height = width * 292 / 720
    x = max(0, min(720 - width, (min(xs) + max(xs) - width) / 2))
    y = max(0, min(292 - height, (min(ys) + max(ys) - height) / 2))
    return x, y, width, height


def render_live_map(report, view="locations", index=None):
    if report is None:
        content = '<p class="error" role="status">Google Analytics live visitor data is temporarily unavailable.</p>'
    else:
        rows, total, fetched, truncated = report
        mapped, unmapped = [], []
        lookup_failed = False
        if rows and index is None:
            try:
                index = city_index()
            except Exception:
                index = {}
                lookup_failed = True
        for code, country, city_id, city, count in sorted(rows, key=lambda row: (-row[4], row[3], row[1], row[2])):
            country = country if normalized(country) not in UNKNOWN else "Country unavailable"
            city_known = normalized(city) not in UNKNOWN
            point = city_point(code, city, index or {})
            if point:
                x, y, region = point
                name = ", ".join(part for part in (city, region if code == "US" else "", country) if part)
                mapped.append((x, y, name, count))
            else:
                name = f"{city if city_known else 'City unavailable'}, {country}"
                unmapped.append((name, count))
        x0, y0, width, height = viewport([(x, y) for x, y, _, _ in mapped], view)
        scale = width / 720
        marks, items = [], []
        for i, (x, y, name, count) in enumerate(mapped):
            safe = html.escape(name)
            r = 6 * scale
            marks.append(
                f'<a href="#loc-{i}" aria-label="{safe}: {count:,} active users">'
                f'<g transform="translate({x:.4f} {y:.4f})">'
                f'<title>{safe}: {count:,} active users</title>'
                f'<circle class="halo" r="{r * 1.9:.4f}" fill="#16a34a" opacity=".22"/>'
                f'<circle class="marker" r="{r:.4f}" fill="#15803d" stroke="#fff" stroke-width="{1.6 * scale:.4f}"/>'
                f'<text x="{10 * scale:.4f}" y="{-7 * scale:.4f}" font-size="{13 * scale:.4f}" '
                f'fill="#14532d" stroke="#fff" stroke-width="{2 * scale:.4f}" paint-order="stroke" '
                f'font-weight="700">{count:,}</text></g></a>'
            )
            items.append(f'<li id="loc-{i}"><span class="dot"></span>{safe} <strong>{count:,}</strong></li>')
        for name, count in unmapped:
            items.append(f'<li class="unmapped">{html.escape(name)} <strong>{count:,}</strong> <small>Not mapped</small></li>')
        value = f"{total:,}" if total is not None else "Unavailable"
        status = "Connected to Google Analytics"
        if total == 0 and not rows:
            status = "No active visitors reported in the last 30 minutes."
        elif not rows:
            status = "No city-level locations were returned by Google Analytics."
        elif not mapped:
            status = "Active visitors reported, but no cities could be mapped confidently."
        if lookup_failed:
            status += " City lookup is temporarily unavailable."
        if truncated:
            status += " Location list is limited to 300 rows."
        controls = (
            '<nav aria-label="Map view"><a href="?view=locations"' +
            (' aria-current="page"' if view != "world" else '') +
            '>Zoom to visitors</a><a href="?view=world"' +
            (' aria-current="page"' if view == "world" else '') + '>World view</a></nav>'
        )
        content = (
            f'<header><div><strong class="total">{value}</strong><span> active visitors · last 30 minutes</span></div>'
            f'<small>{html.escape(status)}</small></header>{controls}'
            f'<svg role="img" aria-label="Approximate city locations of active visitors" '
            f'viewBox="{x0:.4f} {y0:.4f} {width:.4f} {height:.4f}">'
            f'<g fill="#dbe5ec" stroke="#fff" stroke-width="{.7 * scale:.4f}" fill-rule="evenodd">{basemap()}</g>'
            + "".join(marks) + '</svg>'
            + ('<ul aria-label="Visitor locations">' + "".join(items) + '</ul>' if items else '')
            + f'<small>Updated {fetched:%H:%M UTC} · Refreshes every minute. '
              'Locations are approximate city centers, not GPS. Ambiguous or missing cities are listed without a marker. '
              'City data: GeoNames (CC BY 4.0).</small>'
        )
    return f"""<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="refresh" content="60">
<title>Live website visitors</title><style>
body{{margin:0;color:#132640;font:14px system-ui;overflow-x:hidden}}header{{display:grid;gap:3px}}
.total{{font-size:26px;color:#166534}}nav{{display:flex;gap:8px;margin:8px 0;flex-wrap:wrap}}
nav a{{padding:5px 9px;border:1px solid #b8cbd7;border-radius:6px;color:#14532d;text-decoration:none}}
nav a[aria-current]{{background:#166534;color:#fff}}svg{{display:block;width:100%;height:auto;max-height:225px;background:#f3f8fc;border-radius:10px}}
ul{{list-style:none;padding:0;display:grid;gap:4px;margin:8px 0;max-height:110px;overflow:auto}}
li{{padding:5px 8px;background:#edf5fb;border-radius:5px;display:flex;align-items:center;gap:6px}}
li strong{{margin-left:auto}}li:target{{outline:2px solid #15803d;outline-offset:-2px}}
.dot{{display:inline-block;width:9px;height:9px;background:#15803d;border-radius:50%;flex:none}}
small{{color:#435d75;font-size:12px}}.error{{color:#9b1c1c}}
.halo{{transform-box:fill-box;transform-origin:center;animation:pulse 2s ease-out infinite}}
@keyframes pulse{{0%{{opacity:.65;transform:scale(.55)}}100%{{opacity:0;transform:scale(1.5)}}}}
@media(prefers-reduced-motion:reduce){{.halo{{animation:none}}}}
</style></head><body>{content}</body></html>""".encode("utf-8")
