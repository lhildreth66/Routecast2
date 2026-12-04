"""Daily Emergent VPN Android download summary, sent through the VPN backend's owner-notification queue.

Two independent sources are reported side by side and never combined:
  * Google Play: Play Console install statistics exported to the Play reporting bucket.
  * Google Ads: install conversions attributed to Android app campaigns.
The backend queues at most one email per report date, so restarts and several dashboard
instances cannot cause duplicates. Missing data is reported as unavailable, never as zero.
"""
import csv
import io
import json
import os
import re
import threading
import time
from datetime import date, datetime, timedelta, timezone
from urllib.parse import quote
from urllib.request import Request, urlopen

import google_ads_view
import vpn_customers

PACKAGE = "com.emergentvpn"
PRODUCT = "emergent-vpn"
SEND_AFTER_HOUR = 8     # Eastern Time
GIVE_UP_HOUR = 12       # after this, send even if both sources are unavailable
CHECK_SECONDS = 900
INSTALL_COLUMN = "Daily User Installs"
BUCKET = re.compile(r"gs://(pubsite_prod_[a-zA-Z0-9_-]+)/earnings/?")


def decode_report(raw):
    return raw.decode("utf-16" if raw.startswith((b"\xff\xfe", b"\xfe\xff")) else "utf-8-sig")


def parse_play_installs(raw):
    """Newest (date, installs) row from a Play Console installs overview CSV."""
    reader = csv.DictReader(io.StringIO(decode_report(raw)))
    if not {"Date", INSTALL_COLUMN}.issubset(reader.fieldnames or []):
        raise ValueError("Unrecognized Play installs columns")
    rows = []
    for row in reader:
        if row.get("Package Name", PACKAGE).strip() not in ("", PACKAGE):
            continue
        try:
            rows.append((date.fromisoformat(row["Date"].strip()), int(row[INSTALL_COLUMN].replace(",", "").strip())))
        except ValueError:
            continue
    if not rows:
        raise ValueError("No install rows")
    return max(rows)


def fetch_play_object(bucket, name):
    import google.auth
    from google.auth.transport.requests import AuthorizedSession
    credentials, _ = google.auth.default(scopes=["https://www.googleapis.com/auth/devstorage.read_only"])
    url = "https://storage.googleapis.com/storage/v1/b/" + quote(bucket, safe="") + "/o/" + quote(name, safe="")
    with AuthorizedSession(credentials) as session:
        with session.get(url, params={"alt": "media"}, timeout=20, stream=True) as response:
            if response.status_code == 404:
                return None
            if response.status_code != 200:
                raise RuntimeError("Google Storage HTTP " + str(response.status_code))
            body = bytearray()
            for chunk in response.iter_content(65536):
                body.extend(chunk)
                if len(body) > 5_000_000:
                    raise RuntimeError("Report exceeds size limit")
            return bytes(body)


def play_source(now, fetch=fetch_play_object):
    uri = os.getenv("PLAY_EARNINGS_URI", "").strip()
    match = BUCKET.fullmatch(uri)
    if not match:
        return {"installs": None, "note": "Google Play reporting bucket is not configured"}
    months = []
    day = now.date().replace(day=1)
    for _ in range(2):
        months.append(day.strftime("%Y%m"))
        day = (day - timedelta(days=1)).replace(day=1)
    latest = None
    try:
        for month in months:
            raw = fetch(match[1], f"stats/installs/installs_{PACKAGE}_{month}_overview.csv")
            if raw is None:
                continue
            try:
                latest = parse_play_installs(raw)
                break
            except ValueError as error:
                if str(error) != "No install rows":
                    raise
    except Exception:
        # Exception text can contain bucket paths; keep the note generic.
        return {"installs": None, "note": "Google Play install report could not be read"}
    if latest is None:
        return {"installs": None, "note": "No Google Play install report has been published yet"}
    return {"data_date": latest[0].isoformat(), "installs": latest[1]}


def ads_source(report=google_ads_view.report):
    customer = os.getenv("GOOGLE_ADS_CUSTOMER_ID", "").strip().replace("-", "")
    if customer != google_ads_view.ACCOUNT:
        return {"installs": None, "note": "Google Ads reporting is not configured"}
    data, message = report(customer)
    if not data:
        return {"installs": None, "note": message or "Google Ads report unavailable"}
    days = data["products"][PRODUCT]
    # The Ads report uses the account's own time zone, so use its calendar rather than Eastern.
    day = str(date.fromisoformat(data["end"]) - timedelta(days=1))
    installs = days.get(day, {}).get("installs")
    if installs is None:
        return {"installs": None, "note": "Install conversion action is unavailable for this app"}
    return {"data_date": day, "installs": installs,
            "note": "Attributed conversions can be fractional and revised later"}


def build_payload(report_date, now, play=play_source, ads=ads_source):
    return {"report_date": report_date.isoformat(), "google_play": play(now), "google_ads": ads()}


def summary_url():
    endpoint = os.getenv("EMERGENT_CUSTOMERS_URL", "").strip()
    if not endpoint.startswith("https://") or not endpoint.endswith("/customers"):
        return None
    return endpoint.removesuffix("/customers") + "/android-download-summary"


def post_summary(url, key, payload, opener=urlopen):
    request = Request(url, data=json.dumps(payload).encode(), method="POST",
                      headers={"X-Admin-Key": key, "Content-Type": "application/json", "Accept": "application/json"})
    with opener(request, timeout=20) as response:
        return json.load(response)


def run_once(now, sent, build=build_payload, post=post_summary):
    """Send yesterday's (Eastern) summary once the morning window opens. `sent` holds finished dates."""
    local = now.astimezone(vpn_customers.EASTERN)
    report_date = local.date() - timedelta(days=1)
    url, key = summary_url(), os.getenv("EMERGENT_CUSTOMERS_KEY", "").strip()
    if not url or not key or report_date in sent or local.hour < SEND_AFTER_HOUR:
        return None
    payload = build(report_date, now)
    if payload["google_play"]["installs"] is None and payload["google_ads"]["installs"] is None and local.hour < GIVE_UP_HOUR:
        return None  # both sources may simply not be ready yet; try again later
    result = post(url, key, payload)
    sent.add(report_date)
    return result


def start():
    """Background loop; only runs when VPN_DAILY_SUMMARY=1 and the VPN backend is configured."""
    if os.getenv("VPN_DAILY_SUMMARY") != "1" or not summary_url():
        return None
    sent = set()

    def loop():
        while True:
            try:
                run_once(datetime.now(timezone.utc), sent)
            except Exception as error:
                print(f"Android download summary attempt failed: {type(error).__name__}", flush=True)
            time.sleep(CHECK_SECONDS)

    thread = threading.Thread(target=loop, name="android-download-summary", daemon=True)
    thread.start()
    return thread
