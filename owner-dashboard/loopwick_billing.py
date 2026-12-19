"""Private, aggregate-only Loopwick billing report; never render customer identifiers."""
import html
import json
import os
import re
from datetime import datetime, timezone
from urllib.request import Request, urlopen

REPORT_URL = "https://loopwick-api.onrender.com/api/owner-report/billing"

def load_billing():
    token = os.getenv("LOOPWICK_OWNER_REPORT_TOKEN", "").strip()
    if not re.fullmatch(r"[a-fA-F0-9]{64}", token):
        return None, "Owner billing report is not configured."
    try:
        request = Request(REPORT_URL, headers={"Authorization": "Bearer " + token, "Accept": "application/json"})
        with urlopen(request, timeout=8) as response:
            if response.geturl() != REPORT_URL:
                raise ValueError("Unexpected redirect")
            raw = response.read(8193)
        if len(raw) > 8192:
            raise ValueError("Oversize report")
        data = json.loads(raw)
        if data.get("version") != 1 or data.get("product") != "loopwick":
            raise ValueError("Unexpected report")
        fields = ("registered_accounts", "subscription_records", "active_agreements", "cancelled_agreements", "suspended_agreements")
        if any(type(data.get(k)) is not int or data[k] < 0 for k in fields):
            raise ValueError("Invalid count")
        stamp = datetime.fromisoformat(data["fetched_at"].replace("Z", "+00:00"))
        if stamp.tzinfo is None or not -60 <= (datetime.now(timezone.utc) - stamp).total_seconds() <= 900:
            raise ValueError("Stale report")
        if data["active_agreements"] > data["subscription_records"]:
            raise ValueError("Inconsistent report")
        return data, ""
    except Exception:
        return None, "Live billing report unavailable."

def render_loopwick_billing():
    data, error = load_billing()
    if data is None:
        return '<section class="panel"><h2>Loopwick accounts &amp; billing</h2><p>' + html.escape(error) + '</p></section>'
    fields = (
        ("Registered accounts", "registered_accounts"),
        ("Subscription records", "subscription_records"),
        ("Active PayPal agreements", "active_agreements"),
        ("Cancelled agreements", "cancelled_agreements"),
        ("Suspended agreements", "suspended_agreements"),
    )
    cards = "".join('<section class="tile"><small>' + html.escape(label) + '</small><strong>' +
                    str(data[key]) + '</strong></section>' for label, key in fields)
    return ('<section class="panel"><h2>Loopwick accounts &amp; billing</h2><div class="kpis">' +
            cards + '</div><p>Paid subscribers, active free trials and collected revenue: not yet verified with PayPal. '
            'An active agreement is not necessarily a paying customer.</p></section>')
