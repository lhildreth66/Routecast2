"""Private country-level GA4 realtime reporting for HildrethTechnology.com."""
import html
import json
from datetime import datetime, timezone
from pathlib import Path
from threading import Lock
from time import monotonic

from ga4_reports import property_id

# Country outlines from Natural Earth, via world-atlas countries-110m (public domain).
WORLD = json.loads(Path(__file__).with_name("world_paths.json").read_text())
COLORS = ("#e2e8f0", "#a5d7f1", "#53aade", "#237bc2", "#124b86")
LOCK = Lock()
CACHE = {}


def realtime_countries():
    prop = property_id("hildreth-technology")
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
        response = BetaAnalyticsDataClient(credentials=credentials).run_realtime_report(
            RunRealtimeReportRequest(
                property=f"properties/{prop}",
                dimensions=[Dimension(name="countryId"), Dimension(name="country")],
                metrics=[Metric(name="activeUsers")],
                limit=300,
            ),
            timeout=8,
        )
        rows = [
            (row.dimension_values[0].value, row.dimension_values[1].value, int(row.metric_values[0].value))
            for row in response.rows
        ]
        result = rows, datetime.now(timezone.utc)
        CACHE[prop] = monotonic(), result
        return result


def render_live_map(report):
    if report is None:
        status = '<p role="status">Live visitor data is temporarily unavailable.</p>'
        content = ""
    else:
        rows, fetched = report
        counts = {code: count for code, _, count in rows if code}
        peak = max(counts.values(), default=0)
        paths = []
        for code, name, outline in WORLD:
            count = counts.get(code, 0)
            shade = min(4, (4 * count + peak - 1) // peak) if count and peak else 0
            label = html.escape(f"{name}, {count} active users" if count else name)
            paths.append(f'<path d="{outline}" fill="{COLORS[shade]}"><title>{label}</title></path>')
        content = (
            '<svg role="img" aria-label="World map of active visitors by country" viewBox="0 0 720 292" '
            'stroke="#fff" stroke-width=".45" fill-rule="evenodd">'
            + "".join(paths) + "</svg>"
        )
        if rows:
            items = "".join(
                f"<li>{html.escape(name if name != '(not set)' else 'Location unavailable')} <strong>{count:,}</strong></li>"
                for _, name, count in sorted(rows, key=lambda row: (-row[2], row[1]))[:6]
            )
            content += "<ul>" + items + "</ul>"
        status = "" if rows else '<p role="status">No active visitors reported in this window.</p>'
        status += f"<small>Last updated {fetched:%H:%M UTC} · Refreshes every minute</small>"

    return f"""<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="refresh" content="60">
<title>Live website visitors</title><style>
body{{margin:0;color:#132640;font:1rem system-ui}}svg{{display:block;width:100%;max-height:280px;background:#f7fbff;border-radius:.75rem}}
ul{{list-style:none;padding:0;display:flex;gap:.45rem 1rem;flex-wrap:wrap}}li{{padding:.3rem .5rem;background:#edf5fb;border-radius:.3rem}}
small{{color:#435d75}}
</style></head><body>{content}{status}</body></html>""".encode("utf-8")
