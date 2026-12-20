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


def realtime_locations(product="hildreth-technology"):
    # Only the two authenticated owner-dashboard panels may request realtime maps.
    if product not in ("hildreth-technology", "loopwick"):
        return None
    prop = property_id(product)
    if not prop:
        return None
    with LOCK:
        cached = CACHE.get(prop)
        if cached and monotonic() - cached[0] < 55:
            return cached[1]
        from google.analytics.data_v1beta import BetaAnalyticsDataClient
        from google.analytics.data_v1beta.types import Dimension, Metric, RunRealtimeReportRequest
        import google.auth

        credentials, _ = google.auth.default(scopes=["https://www.googleapis.com/auth/analytics.readonly"])
        client = BetaAnalyticsDataClient(credentials=credentials)
        response = client.run_realtime_report(
            RunRealtimeReportRequest(
                property=f"properties/{prop}",
                dimensions=[Dimension(name=name) for name in ("countryId", "country", "cityId", "city")],
                metrics=[Metric(name="activeUsers")],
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
        # Query the property-wide distinct-user count separately; per-city counts can overlap.
        total = None
        try:
            overall = client.run_realtime_report(
                RunRealtimeReportRequest(property=f"properties/{prop}",
                                         metrics=[Metric(name="activeUsers")]),
                timeout=8,
            )
            if overall.rows:
                total = int(overall.rows[0].metric_values[0].value)
            else:
                total = 0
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


# Presets use the same projected coordinate system as the basemap.
# The U.S. view includes mainland Alaska, Hawaii and the contiguous states.
WORLD_VIEW = (0, 0, 720, 292)
US_VIEW = (0, 0, 250, 150)
LOWER48_VIEW = (96, 54, 150, 80)
VIEWS = {"auto", "us", "lower48", "world", "locations"}


def zoom_level(value):
    try:
        return max(-4, min(4, int(value)))
    except (TypeError, ValueError):
        return 0


def viewport(points, view, zoom=0):
    if view == "us":
        base = US_VIEW
    elif view == "lower48":
        base = LOWER48_VIEW
    elif view == "world" or not points:
        base = WORLD_VIEW
    else:
        xs, ys = zip(*points)
        width = min(720, max(56, max(xs) - min(xs) + 26, (max(ys) - min(ys) + 26) * 720 / 292))
        height = width * 292 / 720
        base = ((min(xs) + max(xs) - width) / 2,
                (min(ys) + max(ys) - height) / 2, width, height)
    bx, by, bw, bh = base
    factor = 1.55 ** (-zoom_level(zoom))
    width, height = min(720, bw * factor), min(292, bh * factor)
    # Keep zoom centered on the selected view and clamp it within the map.
    x = max(0, min(720 - width, bx + bw / 2 - width / 2))
    y = max(0, min(292 - height, by + bh / 2 - height / 2))
    return x, y, width, height


def automatic_view(rows, points):
    if points and rows and all(row[0].upper() == "US" for row in rows):
        x, y, w, h = LOWER48_VIEW
        if all(x + 8 <= px <= x + w - 8 and y + 8 <= py <= y + h - 8
               for px, py in points):
            return "lower48"
        return "us"
    return "world"


def render_live_map(report, view="auto", index=None, zoom=0):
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
        points = [(x, y) for x, y, _, _ in mapped]
        view = view if view in VIEWS else "auto"
        zoom = zoom_level(zoom)
        effective_view = automatic_view(rows, points) if view == "auto" else view
        x0, y0, width, height = viewport(points, effective_view, zoom)
        scale = max(width / 420, height / 245)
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
        presets = (("auto", "Auto"), ("lower48", "Lower 48"),
                   ("us", "United States"), ("world", "World"),
                   ("locations", "Zoom to visitors"))
        links = []
        for key, label in presets:
            selected = ' aria-current="page"' if key == view else ''
            links.append(f'<a href="?view={key}&amp;zoom=0"{selected}>{label}</a>')
        controls = (
            '<nav aria-label="Map view">' + "".join(links) + '</nav>'
            '<nav class="zoom" aria-label="Map zoom">'
            f'<a aria-label="Zoom out" href="?view={view}&amp;zoom={max(-4, zoom - 1)}">− Zoom out</a>'
            f'<a aria-label="Zoom in" href="?view={view}&amp;zoom={min(4, zoom + 1)}">+ Zoom in</a>'
            f'<a href="?view={view}&amp;zoom=0">Reset zoom</a></nav>'
        )
        content = (
            f'<header><div><strong class="total">{value}</strong><span> active visitors · last 30 minutes</span></div>'
            f'<small>{html.escape(status)}</small></header>{controls}'
            f'<svg role="img" aria-label="Approximate city locations of active visitors" '
            f'viewBox="{x0:.4f} {y0:.4f} {width:.4f} {height:.4f}" preserveAspectRatio="xMidYMid meet">'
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
nav a[aria-current]{{background:#166534;color:#fff}}.zoom{{margin-top:0}}nav a{{min-height:32px;display:inline-flex;align-items:center}}svg{{display:block;width:100%;height:clamp(190px,42vw,300px);background:#f3f8fc;border-radius:10px}}
ul{{list-style:none;padding:0;display:grid;gap:4px;margin:8px 0;max-height:110px;overflow:auto}}
li{{padding:5px 8px;background:#edf5fb;border-radius:5px;display:flex;align-items:center;gap:6px}}
li strong{{margin-left:auto}}li:target{{outline:2px solid #15803d;outline-offset:-2px}}
.dot{{display:inline-block;width:9px;height:9px;background:#15803d;border-radius:50%;flex:none}}
small{{color:#435d75;font-size:12px}}.error{{color:#9b1c1c}}
.halo{{transform-box:fill-box;transform-origin:center;animation:pulse 2s ease-out infinite}}
@keyframes pulse{{0%{{opacity:.65;transform:scale(.55)}}100%{{opacity:0;transform:scale(1.5)}}}}
@media(prefers-reduced-motion:reduce){{.halo{{animation:none}}}}
</style></head><body>{content}</body></html>""".encode("utf-8")
