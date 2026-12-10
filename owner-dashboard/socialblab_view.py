"""Read-only SocialBlab reporting; never calls paid X endpoints from page loads."""
import html
import json
import os
import re
from datetime import date, timedelta
from urllib.request import Request, build_opener, HTTPRedirectHandler

URL = "https://tiktok-hooks.onrender.com/api/socialblab/owner-report"

class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None

def report():
    token = os.getenv("SOCIALBLAB_OWNER_REPORT_TOKEN", "")
    if not re.fullmatch(r"[a-fA-F0-9]{64}", token):
        return None
    try:
        req = Request(URL, headers={"Authorization": "Bearer " + token, "Accept": "application/json"})
        with build_opener(NoRedirect()).open(req, timeout=8) as response:
            raw = response.read(65537)
        if len(raw) > 65536:
            return None
        data = json.loads(raw)
        if data.get("version") != 1 or data.get("account", "").lower() != "kindcurious26":
            return None
        rows = data["history"]
        if not isinstance(rows, list) or len(rows) > 366:
            return None
        seen = set()
        for row in rows:
            day = date.fromisoformat(row["day"])
            if day in seen or type(row["followers"]) is not int or not 0 <= row["followers"] <= 2**53-1:
                return None
            seen.add(day)
        return sorted(rows, key=lambda row: row["day"])
    except Exception:
        return None

def render_socialblab():
    rows = report()
    heading = '<section class="panel"><h2>SocialBlab – Social Media Analytics</h2><p>X · @KindCurious26 · Daily follower snapshots</p>'
    if not rows:
        return heading + '<p>Follower history not available yet. No follower counts assumed.</p></section>'
    latest = rows[-1]
    day = date.fromisoformat(latest["day"])
    counts = {r["day"]: r["followers"] for r in rows}
    def delta(days):
        previous = counts.get((day-timedelta(days=days)).isoformat())
        return "—" if previous is None else format(latest["followers"]-previous, "+,d")
    cards = [("Followers", format(latest["followers"], ",d")), ("Daily change", delta(1)), ("7-day change", delta(7)), ("30-day change", delta(30))]
    body = '<div class="kpis">' + ''.join(f'<div class="tile"><small>{label}</small><strong>{value}</strong></div>' for label,value in cards) + '</div>'
    body += '<p>Latest snapshot: '+html.escape(latest["day"])+' · Missing comparison dates are shown as —.</p>'
    body += '<table style="width:100%"><thead><tr><th>Date</th><th>Followers</th></tr></thead><tbody>'
    for row in reversed(rows[-30:]):
        body += f'<tr><td>{html.escape(row["day"])}</td><td>{row["followers"]:,}</td></tr>'
    return heading + body + '</tbody></table></section>'
