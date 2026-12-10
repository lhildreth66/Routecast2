"""Private, read-only RouteCast subscriber dashboard.
Run python3 owner-dashboard/dashboard.py in a trusted Codespace.
Keep port 8765 PRIVATE. Enter the admin key only at the terminal prompt.
"""
import base64
import getpass
import hmac
import html
import json
import os
import secrets
from datetime import datetime, timedelta, timezone
from email import policy
from email.parser import BytesParser
from publishing_view import render_youtube, render_kdp, parse_report, save_kdp, MAX_UPLOAD, PERIODS as CREATOR_PERIODS, YOUTUBE_CHANNELS, DEFAULT_CHANNEL
from urllib.parse import urlsplit, parse_qs
from ga4_reports import report as ga4_report, PERIODS
from web_view import render_web
from live_map import realtime_locations, render_live_map
from marketing_view import render_marketing
from revenuecat_view import render_revenuecat
from play_earnings import render_play
from endoscopy_view import render_endoscopy
from pwa import ASSETS, HEAD
import routecast_customers
import vpn_customers
import vpn_notifications
from tikhooks_view import render_tikhooks
from portfolio_view import render_overview, CSS as PORTFOLIO_CSS, remember_route, clear_route
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

URL = "https://routecast-backend.onrender.com/api/admin/stats"

# Product inventory from the public Hildreth Technologies portfolio.
# Website status is not a confirmation of App Store / Google Play availability.
APPS = {
    "hildreth-technology": ("HildrethTechnology.com", "Live", "Corporate website"),
    "cozy-willow-press": ("Cozy Willow Press", "Live", "Bookstore"),
    "routecast": ("RouteCast", "Live", "Travel & weather"),
    "emergent-vpn": ("Emergent VPN", "Live", "Privacy & networking"),
    "medpolicyref": ("MedPolicyRef", "Live", "Medical policy SaaS"),
    "endoscopy-nurse-pro": ("Endoscopy Nurse Pro", "Live", "Nursing education"),
    "patriot-news-us": ("Patriot News US", "Live", "Digital publishing"),
    "tikhooks2": ("TikHooks2", "Live", "Creator tools"),
    "simple-background-remover": ("Simple Background Remover", "In testing", "Photo utility"),
    "amazon-kdp": ("Amazon KDP Publishing", "Reporting setup", "Book sales & royalties"),
    "youtube-content": ("YouTube Channel Analytics", "Reporting setup", "Video views & engagement"),
}


# Owner-confirmed product types; store publication status still requires verification.
PRODUCT_TYPES = {
    "hildreth-technology": "Website",
    "cozy-willow-press": "Website",
    "routecast": "Mobile app",
    "emergent-vpn": "Mobile app",
    "endoscopy-nurse-pro": "Mobile app",
    "simple-background-remover": "Mobile app (testing)",
    "medpolicyref": "Website",
    "patriot-news-us": "Website",
    "tikhooks2": "Website",
    "amazon-kdp": "Publishing",
    "youtube-content": "Video content",
}

def product_metrics(key):
    if PRODUCT_TYPES[key] == "Website":
        traffic = ("Visitors this month", "Sessions this month", "Page views", "Average engaged time", "Bounce rate", "Returning visitors")
        if key == "hildreth-technology":
            return traffic + ("Contact submissions", "Product link clicks", "Contact completion rate")
        return traffic + ("Paying subscribers", "Active accounts", "New registrations", "Signup completion rate", "Revenue")
    return ("Apple subscribers", "Google Play subscribers", "Direct subscriptions", "Trials", "Active accounts", "Revenue")

def product_panels(key):
    if PRODUCT_TYPES[key] == "Website":
        panels = [
            ("Visitor Sources", "Traffic by referring domain, direct, organic search, social, referral and campaign. Direct includes unknown sources."),
            ("Visitor Geography", "Approximate country and region totals only; no precise coordinates."),
            ("Most Visited Pages", "Page views, engaged time, entries and exits by normalized page path."),
            ("Engagement & Bounce", "Session and engagement trends, landing-page bounce rates, device and browser categories."),
            ("Conversion Funnel", "Visit, product or contact click, contact form start and submission." if key == "hildreth-technology" else "Visit, signup start, validation, registration, verification and purchase where applicable."),
            ("Errors & Drop-off Signals", "Allowlisted error codes, form step failures, slow requests and failed submissions. These are diagnostic clues, not proof of why a visitor left."),
            ("Recent Customer Suggestions", "Feedback integration pending."),
            ("Recent Trends", "Daily, weekly and monthly comparisons need first-party event collection."),
        ]
        if key == "hildreth-technology":
            panels.append(("Product Referrals", "Outbound clicks to each portfolio product and app-store listing, with conversion attribution only where supported."))
        return panels
    return [
        ("Subscriber Sources", "Store availability and account data need verification."),
        ("Most Used Features", "First-party product analytics not connected."),
        ("Recent Customer Suggestions", "Feedback integration pending."),
        ("Recent Trends", "Historical data and reporting not connected."),
    ]

def navigation(selected):
    entries = [("portfolio", "All products", "/")] + [(k, v[0], "/apps/" + k) for kind in ("Mobile app", "Website", "Mobile app (testing)", "Publishing", "Video content") for k, v in APPS.items() if PRODUCT_TYPES[k] == kind]
    return "".join(
        f'<a href="{href}"' + (' class="selected" aria-current="page"' if key == selected else '') +
        f'>{html.escape(name)}</a>' for key, name, href in entries
    )

def counts(data):
    p = data["subscriptions_by_provider"]
    result = {"Apple App Store": p["apple"], "Google Play": p["google"],
              "Combined store accounts": p["apple"] + p["google"],
              "Free trials": data["trialing_users"], "Direct / Stripe": p["stripe"],
              "Manually granted": p["admin"], "All active accounts": data["active_subscriptions"],
              "Registered accounts": data["total_users"], "Verified accounts": data["verified_users"]}
    if any(type(v) is not int or v < 0 for v in result.values()):
        raise ValueError("Invalid count")
    result["Provider not identified"] = max(0, result["All active accounts"] - sum(p[k] for k in ("apple", "google", "stripe", "admin")))
    return result

def fetch_stats(key):
    request = Request(URL, headers={"X-Admin-Key": key, "Accept": "application/json"})
    with urlopen(request, timeout=20) as response:
        return json.load(response)

CUSTOMER_COLUMNS = {
    "name": "Name",
    "email": "Email",
    "created_at": "Registered",
    "email_verified": "Email verification",
    "subscription_status": "Subscription status",
}


VPN_CUSTOMER_COLUMNS = {
    **CUSTOMER_COLUMNS,
    "subscription_start": "Subscription / trial start (ET)",
    "subscription_expiration": "Expiration (ET)",
    "subscription_plan": "Plan",
    "subscription_provider": "Billing platform",
    "customer_country_code": "Country (approx.)",
}
VPN_CUSTOMER_COLUMNS["created_at"] = "Registered (ET)"


def customer_date(user, field="created_at"):
    value = user.get(field)
    if not isinstance(value, str):
        return None
    try:
        date = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return None
    return date if date.tzinfo else date.replace(tzinfo=timezone.utc)


def render_vpn_summary(accounts, total):
    """Summary cards for genuine customers; known test and reviewer accounts are counted apart."""
    figures = vpn_customers.summarize(accounts)
    genuine, test = figures["genuine"], figures["test"]
    cards = (
        ("Total registered customers", genuine["total"]),
        ("New registrations today (ET)", genuine["today"]),
        ("New registrations, last 7 days", genuine["last_7_days"]),
        ("Active paying subscribers", genuine[vpn_customers.PAID]),
        ("Active free trials", genuine[vpn_customers.TRIALING]),
        ("Registered without a subscription", genuine[vpn_customers.NO_SUBSCRIPTION]),
        ("Expired subscriptions", genuine[vpn_customers.EXPIRED]),
        ("Complimentary accounts", genuine[vpn_customers.COMPLIMENTARY]),
        ("Accounts requiring verification", genuine[vpn_customers.NEEDS_VERIFICATION]),
    )
    tiles = "".join(f'<section class="card"><small>{html.escape(label)}</small><strong>{value:,}</strong></section>' for label, value in cards)
    loaded = len(accounts)
    note = "" if loaded >= total else f" Only {loaded:,} of {total:,} accounts could be loaded; figures are incomplete."
    return (f'<div class="cards" role="group" aria-label="Customer summary">{tiles}</div>'
            f'<p>Genuine customer statistics exclude <strong>{test["total"]:,}</strong> known test and reviewer accounts '
            '(sandbox subscriptions, reserved test domains and addresses in VPN_TEST_ACCOUNT_EMAILS), which stay listed in the table. '
            'Paid means an active Google Play or Apple subscription recorded as production; accounts that cannot be verified are '
            f'shown as Needs Verification. Active access is not independently confirmed payment.{note}</p>')


def render_vpn_geography(accounts, total):
    groups = vpn_customers.summarize_geography(accounts)
    rows = "".join(
        "<tr>" + "".join(f"<td>{html.escape(str(value))}</td>" for value in (
            g["country"], g["total"], g[vpn_customers.PAID], g[vpn_customers.TRIALING],
            g[vpn_customers.NO_SUBSCRIPTION], g[vpn_customers.EXPIRED],
            g[vpn_customers.COMPLIMENTARY], g[vpn_customers.NEEDS_VERIFICATION]
        )) + "</tr>" for g in groups
    )
    known = sum(g["total"] for g in groups if g["country"] != "Unknown")
    genuine = sum(g["total"] for g in groups)
    coverage = f"{known:,} of {genuine:,} genuine customers have a recorded country."
    if len(accounts) < total:
        coverage += " Some account pages are missing; totals are incomplete."
    return (
        '<section class="card"><h2>Customer geography</h2>'
        '<p>' + coverage + ' Source: RevenueCat last-seen country, not verified home or billing country. '
        'Known tests are excluded. No IP or GPS collected for this report. '
        'State, city, revenue and advertising attribution are not available from these account fields.</p>'
        '<div class="table" role="region" aria-label="Customer geography" tabindex="0">'
        '<table><thead><tr><th>Country</th><th>Customers</th><th>Paid</th><th>Trial</th>'
        '<th>No subscription</th><th>Expired</th><th>Complimentary</th><th>Needs verification</th>'
        '</tr></thead><tbody>' + (rows or '<tr><td colspan="8">No customers</td></tr>') +
        '</tbody></table></div></section>'
    )


def render_routecast_summary(accounts, total):
    figures = routecast_customers.summarize(accounts)
    tiles = "".join(f'<section class="card"><small>{html.escape(label)}</small><strong>{figures[name]:,}</strong></section>'
                    for label, name in routecast_customers.SUMMARY_CARDS)
    note = "" if len(accounts) >= total else f" Only {len(accounts):,} of {total:,} accounts could be loaded; figures are incomplete."
    return (f'<div class="cards" role="group" aria-label="Customer summary">{tiles}</div>'
            '<p>Dates are Eastern Time. Apple paid and trial counts exclude sandbox subscriptions, which are counted separately. '
            f'Entitlement is confirmed server-side with RevenueCat; blank fields are not inferred.{note}</p>')


def render_customers(key, page, sort="created_at", direction="desc", product="routecast", endpoint=None):
    title = html.escape(APPS[product][0])
    app_path = "/apps/" + product
    endpoint = endpoint or URL.removesuffix("/stats") + "/users"
    per_page = 25
    vpn = product == "emergent-vpn"
    columns = VPN_CUSTOMER_COLUMNS if vpn else routecast_customers.COLUMNS

    def fetch(batch, size):
        url = endpoint + f"?page={batch}&per_page={size}"
        request = Request(url, headers={"X-Admin-Key": key, "Accept": "application/json"})
        with urlopen(request, timeout=20) as response:
            return json.load(response)

    if True:
        batch_size = 100
        data = fetch(1, batch_size)
        accounts = list(data["users"])
        for batch in range(2, (data["total"] + batch_size - 1) // batch_size + 1):
            accounts.extend(fetch(batch, batch_size)["users"])

        def sort_value(user):
            if not vpn:
                return routecast_customers.sort_value(user, sort)
            if sort == "created_at":
                return customer_date(user)
            if sort == "email_verified":
                return user.get(sort)
            if vpn:
                if sort == "subscription_start":
                    return vpn_customers.start_date(user)
                if sort == "subscription_expiration":
                    return vpn_customers.expiration_date(user)
                if sort == "subscription_status":
                    return vpn_customers.classify(user).casefold()
                if sort == "subscription_plan":
                    value = vpn_customers.plan_label(user)
                    return None if value == "—" else value.casefold()
                if sort == "customer_country_code":
                    return vpn_customers.country_label(user).casefold() if vpn_customers.country_code(user) else None
                if sort == "subscription_provider":
                    value = vpn_customers.provider_label(user)
                    return None if value == "Not recorded" else value.casefold()
            value = user.get(sort)
            return value.casefold() if value and value != "—" else None

        sortable, missing = [], []
        for user in accounts:
            value = sort_value(user)
            if value is None:
                missing.append(user)
            else:
                sortable.append((value, user))
        sortable.sort(key=lambda entry: entry[0], reverse=direction == "desc")
        ordered = [user for _, user in sortable] + missing
        page_accounts = ordered[(page - 1) * per_page:page * per_page]

    recent_summary = ""
    if vpn:
        recent_summary = render_vpn_summary(accounts, data["total"]) + render_vpn_geography(accounts, data["total"])
    else:
        recent_summary = render_routecast_summary(accounts, data["total"])

    rows = []
    for user in page_accounts:
        if not vpn:
            cells = "".join(f"<td>{html.escape(value)}</td>" for value in routecast_customers.row_values(user))
            rows.append(f"<tr>{cells}</tr>")
            continue
        registered = customer_date(user)
        registered_text = vpn_customers.format_eastern(registered, "—") if vpn else user["created_at"][:10]
        if vpn and registered and registered > datetime.now(timezone.utc):
            registered_text += " (future date — check)"
        values = (
            user.get("name") or "—",
            user["email"],
            registered_text,
            {True: "Verified", False: "Unverified"}.get(user.get("email_verified"), "Unknown"),
            vpn_customers.classify(user) if vpn else user["subscription_status"].replace("_", " ").capitalize(),
        )
        if vpn:
            values += (vpn_customers.format_eastern(vpn_customers.start_date(user)), vpn_customers.format_eastern(vpn_customers.expiration_date(user)),
                       vpn_customers.plan_label(user), vpn_customers.provider_label(user), vpn_customers.country_label(user))
        cells = "".join(f"<td>{html.escape(value)}</td>" for value in values)
        rows.append(f"<tr>{cells}</tr>")
    if not rows:
        rows.append(f'<tr><td colspan="{len(columns)}">No accounts on this page.</td></tr>')

    def page_link(number, column=sort, order=direction):
        return f"{app_path}?customers={number}&amp;sort={column}&amp;direction={order}"

    headings = []
    for column, label in columns.items():
        selected = column == sort
        next_direction = "desc" if selected and direction == "asc" else "asc"
        state = ("ascending" if direction == "asc" else "descending") if selected else None
        aria = f' aria-sort="{state}"' if state else ""
        arrow = (' ↑' if direction == "asc" else ' ↓') if selected else ''
        headings.append(f'<th scope="col"{aria}><a href="{page_link(1, column, next_direction)}">{label}<span aria-hidden="true">{arrow}</span></a></th>')

    previous = f'<a href="{page_link(page - 1)}">Previous page</a>' if page > 1 else ""
    next_page = f'<a href="{page_link(page + 1)}">Next page</a>' if page * per_page < data["total"] else ""
    date_controls = (f'<nav aria-label="Registration sort"><a href="{page_link(1, "created_at", "desc")}">Newest first</a><a href="{page_link(1, "created_at", "asc")}">Oldest first</a></nav><p>Dates are shown in Eastern Time. Subscription start uses the recorded subscription or trial start only; "Not recorded" means the account has no such date. Billing platform is the recorded store, not the current device. Unknown values are not inferred.</p>' if vpn else "")
    return f"""<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{title} customers</title><style>
body{{font:1rem system-ui;color:#132640;background:#f1f5fa;margin:0}}
main{{max-width:75rem;margin:auto;padding:clamp(1rem,4vw,3rem)}}
.table{{overflow:auto;background:white;border-radius:.75rem}}
table{{border-collapse:collapse;width:100%;text-align:left}}th,td{{padding:.85rem;border-bottom:1px solid #dce6f3}}
th a{{color:inherit;text-underline-offset:.2em}}
nav{{display:flex;flex-wrap:wrap;gap:1rem;margin-top:1rem}}
.cards{{display:grid;grid-template-columns:repeat(auto-fit,minmax(11rem,1fr));gap:.75rem;margin:1rem 0}}
.card{{background:white;border-radius:.75rem;padding:1rem}}.card small{{display:block;color:#4a607c}}.card strong{{font-size:1.8rem}}
/* VPN directory only: use the available desktop width and keep timestamps intact. */
body.vpn-directory main{{box-sizing:border-box;max-width:110rem;width:100%;padding:clamp(.75rem,2vw,1.75rem)}}
.vpn-directory table{{font-size:.875rem;min-width:80rem}}
.vpn-directory th,.vpn-directory td{{padding:.65rem .45rem;vertical-align:middle}}
.vpn-directory td:nth-child(3),.vpn-directory td:nth-child(6),.vpn-directory td:nth-child(7),.vpn-directory td:nth-child(8),.vpn-directory td:nth-child(9){{white-space:nowrap}}
.vpn-directory td:nth-child(1){{min-width:6.5rem;overflow-wrap:anywhere}}
.vpn-directory td:nth-child(2){{min-width:10rem;max-width:15rem;overflow-wrap:anywhere}}
.vpn-directory td:nth-child(5){{min-width:7rem}}
.vpn-directory .table:focus-visible{{outline:2px solid #1668dc;outline-offset:2px}}
</style></head><body class="{'vpn-directory' if vpn else 'customer-directory'}"><main>
<a href="{app_path}">Back to {title} dashboard</a>
<h1>{title} customers</h1>
{recent_summary}
<p>{data["total"]:,} registered accounts, including accounts without subscriptions. Click a column header to sort.</p>
{date_controls}
<div class="table" tabindex="0" role="region" aria-label="Customer table (scroll horizontally on smaller screens)"><table aria-label="Registered {title} customers"><thead><tr>
{"".join(headings)}
</tr></thead><tbody>{"".join(rows)}</tbody></table></div>
<nav aria-label="Customer pages">{previous}<span>Page {page}</span>{next_page}</nav>
</main></body></html>""".encode("utf-8")


def render(data=None, selected='routecast', include_reports=True):
    metrics = counts(data) if data is not None else {}
    def tile(label, description, accent=False):
        value = f"{metrics[label]:,}" if label in metrics else "—"
        return f'<section class="tile {"accent" if accent else ""}"><small>{html.escape(label)}</small><strong>{value}</strong><span>{html.escape(description)}</span></section>'
    cards = "".join([
        tile("Apple App Store", "Active Apple accounts"),
        tile("Google Play", "Active Google accounts"),
        tile("Combined store accounts", "Active records; payment not verified", True),
        tile("Free trials", "Trialing accounts"),
        tile("Direct / Stripe", "Active direct accounts"),
        tile("All active accounts", "All providers"),
        tile("Registered accounts", "All registrations"),
    ])
    labels = ["Apple App Store", "Google Play", "Direct / Stripe", "Manually granted", "Provider not identified"]
    colors = ["#1561d8", "#3aa7eb", "#8456d9", "#a5afbd", "#d97706"]
    total = sum(metrics.get(k, 0) for k in labels)
    legend = ""
    stops = []
    pos = 0
    for label, color in zip(labels, colors):
        v = metrics.get(label, 0)
        share = 100 * v / total if total else 0
        end = pos + share
        if share:
            stops.append(f"{color} {pos:.8f}% {end:.8f}%")
        pos = end
        detail = f"{v:,} · {share:.1f}%" if data is not None else "—"
        legend += f'<div class="legend-row"><i style="background:{color}"></i><span>{label}</span><b>{detail}</b></div>'
    ring = "conic-gradient(" + ", ".join(stops) + ")" if len(stops) > 1 else (stops[0].split()[0] if stops else "#e4ebf3")
    total_display = f"{total:,}" if data is not None else "—"
    stamp = html.escape(str(data["timestamp"])) if data is not None else "Unavailable — refresh after checking backend access"
    state = "Live backend snapshot" if data is not None else "Live data unavailable"
    extra = "".join(tile(k, d) for k,d in [("Verified accounts","Verified email"),("Manually granted","Complimentary / admin"),("Provider not identified","Difference from listed providers")])
    return f"""<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>RouteCast Owner Dashboard</title>{HEAD}
<style>
*{{box-sizing:border-box}}html{{scroll-behavior:smooth}}body{{margin:0;background:#f3f6fb;color:#12243e;font:15px system-ui,sans-serif}}.layout{{display:grid;grid-template-columns:220px minmax(0,1fr);min-height:100vh}}aside{{background:linear-gradient(170deg,#102b4e,#0c1e36);color:#fff;padding:26px 16px;border-right:1px solid #dce6f3}}.brand{{font-size:26px;font-weight:850;letter-spacing:-1px;margin:0 0 32px 10px}}.brand span{{color:#62c6ef}}nav{{display:grid;gap:6px}}nav a{{color:#e9f1ff;text-decoration:none;padding:12px;border-radius:9px;font-weight:600}}nav a.selected{{background:#1668dc;color:white}}nav a:hover{{background:#dceaff;color:#124eaa}}main{{padding:28px;max-width:1540px;width:100%;min-width:0;margin:auto;align-self:start}}header{{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:12px;margin-bottom:22px}}h1{{font-size:clamp(24px,3vw,36px);letter-spacing:-.8px;margin:0}}h2{{font-size:19px;margin:0 0 18px}}p{{color:#53677b;line-height:1.55}}header p{{margin:5px 0 0}}.refresh{{background:#1668dc;color:white;padding:11px 16px;border-radius:9px;text-decoration:none;font-weight:650}}.kpis{{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px;margin-bottom:18px}}.tile,.panel{{background:white;border:1px solid #dce4ef;border-radius:12px;box-shadow:0 3px 10px #142d4d09;padding:19px;min-width:0}}.tile.accent{{background:#eaf2ff;border-color:#b7d3fa}}.tile h2{{overflow-wrap:anywhere}}.tile small{{color:#31465e;font-weight:650;font-size:13px}}.tile strong{{display:block;font-size:clamp(25px,3vw,34px);margin:8px 0;letter-spacing:-.5px;font-variant-numeric:tabular-nums}}.tile span{{font-size:12px;color:#61748b}}.columns{{display:grid;grid-template-columns:1fr 1fr;gap:16px;margin-bottom:16px}}.chart{{display:flex;align-items:center;flex-wrap:wrap;gap:20px}}.ring{{width:160px;height:160px;border-radius:50%;display:grid;place-items:center;flex:none}}.ring-inner{{width:106px;height:106px;border-radius:50%;background:#fff;display:grid;align-content:center;text-align:center;font-size:12px;color:#61748b}}.ring-inner b{{font-size:24px;color:#12243e}}.legend{{flex:1;min-width:190px}}.legend-row{{display:flex;gap:8px;align-items:center;padding:12px 0;border-bottom:1px solid #edf1f6;font-size:12px}}.legend-row i{{width:10px;height:10px;border-radius:50%;flex:none}}.legend-row b{{margin-left:auto;white-space:nowrap}}.pending{{border:1px dashed #c9d8eb;border-radius:9px;padding:18px;background:#f8fafd;color:#52677c;line-height:1.6}}.status{{font-size:12px;letter-spacing:.03em;font-weight:650;color:#436688}}footer{{font-size:12px;color:#64758a;line-height:1.65;margin-top:18px}}@media(min-width:1500px){{.kpis{{grid-template-columns:repeat(6,minmax(0,1fr))}}}}@media(max-width:960px){{.layout{{grid-template-columns:minmax(0,1fr)}}aside{{min-width:0;border-right:0;border-bottom:1px solid #dce6f3;padding:14px 18px}}.brand{{margin:0 0 8px}}nav{{display:flex;overflow:auto;max-width:100%;min-width:0}}nav a{{white-space:nowrap;flex:none}}main{{padding:18px}}}}@media(max-width:600px){{.columns{{grid-template-columns:minmax(0,1fr)}}.kpis{{grid-template-columns:repeat(2,minmax(0,1fr))}}.tile,.panel{{padding:14px}}}}
</style></head><body><div class="layout"><aside><div class="brand" style="font-size:20px">Hildreth<br><span>Technologies</span></div><nav>{navigation(selected)}</nav><hr style="border:0;border-top:1px solid #dce6f3;margin:20px 0"><nav><a href="#overview">Overview</a><a href="#subscribers">Subscribers</a><a href="/apps/routecast?customers=1">Customers</a><a href="#usage">Usage</a><a href="#suggestions">Suggestions</a><a href="#trends">Trends</a><a href="#marketing">Advertising</a></nav></aside><main id="overview"><header><div><h1>RouteCast Owner Dashboard</h1><p>Private analytics and customer insights · <span class="status">{state}</span></p></div><div><a class="refresh" href="/apps/routecast?customers=1">View Customers</a> <a class="refresh" href="/apps/routecast">Refresh data</a></div></header><div class="kpis">{cards}</div><div class="columns"><section class="panel" id="subscribers"><h2>Subscriber Sources</h2><div class="chart"><div class="ring" style="background:{ring}"><div class="ring-inner"><b>{total_display}</b>Active account<br>breakdown</div></div><div class="legend">{legend}</div></div></section><section class="panel" id="usage"><h2>Most Used Features</h2><div class="pending">Feature tracking is not connected yet. Rankings will appear here once RouteCast starts receiving verified usage events. No example numbers are shown.</div></section></div><div class="columns"><section class="panel" id="suggestions"><h2>Recent Customer Suggestions</h2><div class="pending">The in-app suggestion form and private feedback inbox are planned. No customer suggestions have been collected through this dashboard yet.</div></section><section class="panel" id="trends"><h2>Recent Trends</h2><div class="pending">Historical subscriber growth, conversions, cancellations and app opens require event collection and reconciled subscription history.</div></section></div><div class="kpis">{extra}</div><div id="marketing">{render_marketing("routecast") if include_reports else ""}{render_play("routecast") if include_reports else ""}</div><footer>Backend snapshot: {stamp}<br>Counts reflect active account records in RouteCast, not independently verified paid transactions. Provider not identified is the positive difference between all active accounts and the four listed provider counts; independent database count queries can also differ during concurrent updates. Trials and grants are separate. Canceled-but-unexpired accounts may be omitted. Reconcile with Apple and Google before treating these as definitive paid counts.</footer></main></div></body></html>""".encode()

def render_portfolio(selected="portfolio", web_data=None, period="30", web_error=False, csrf="", channel=DEFAULT_CHANNEL):
    # Reuse the approved dashboard stylesheet, not its data or panels.
    css = render(include_reports=False).decode("utf-8").split("<style>", 1)[1].split("</style>", 1)[0]
    if selected == "portfolio":
        title = "Business portfolio"
        subtitle = "All products · private analytics and customer insights"
        body = render_overview(APPS, PRODUCT_TYPES)
        css += PORTFOLIO_CSS
    elif selected in ("amazon-kdp", "youtube-content"):
        title = APPS[selected][0] + " Dashboard"
        subtitle = APPS[selected][2] + " · private owner reports"
        body = render_kdp(csrf) if selected == "amazon-kdp" else render_youtube(period, channel)
    else:
        name, status, category = APPS[selected]
        title = name + " Owner Dashboard"
        subtitle = PRODUCT_TYPES[selected] + " · " + status + " · " + category
        metrics = product_metrics(selected)
        panel_items = product_panels(selected)
        if selected == "endoscopy-nurse-pro":
            metrics = [m for m in metrics if m not in ("Apple subscribers", "Google Play subscribers", "Active accounts")]
            panel_items = [(label, detail) for label, detail in panel_items
                           if label not in ("Subscriber Sources", "Most Used Features")]
            panel_items = [(label, "Historical subscriptions and cancellation reporting not connected.")
                           if label == "Recent Trends" else (label, detail) for label, detail in panel_items]
        if PRODUCT_TYPES[selected] == "Website" and web_data is not None:
            # Live GA4 report above owns these metrics; do not render duplicate placeholders.
            metrics = [m for m in metrics if m not in ("Visitors this month", "Sessions this month", "Page views", "Bounce rate")]
            panel_items = [(label, detail) for label, detail in panel_items if label not in ("Visitor Sources", "Visitor Geography", "Most Visited Pages", "Recent Trends")]
            panel_items = [("Detailed engagement", "Landing-page engagement and browser breakdown are not connected.") if label == "Engagement & Bounce" else (label, detail) for label, detail in panel_items]
        cards = "".join(
            f'<section class="tile"><small>{html.escape(label)}</small><strong>—</strong><span>Not connected</span></section>'
            for label in metrics
        )
        panels = "".join(
            f'<section class="panel"><h2>{html.escape(label)}</h2><div class="pending">{html.escape(detail)}</div></section>'
            for label, detail in panel_items
        )
        body = '<div class="kpis">' + cards + '</div><div class="columns">' + panels + '</div>'
        if PRODUCT_TYPES[selected] == "Website" and web_data is not None:
            body = '<h2>Additional metrics — connection pending</h2>' + body
    if selected != "portfolio" and PRODUCT_TYPES[selected] == "Website":
        if selected == "cozy-willow-press":
            clicks = web_data.get("buy_pdf_clicks") if web_data is not None else None
            count = "Unavailable" if clicks is None else f"{clicks:,}"
            store_panel = (f'<section class="panel"><h2>Buy PDF clicks</h2><p>{count}</p>'
                           '<p>Clicks to the Payhip product page during the selected period.</p></section>')
            body = render_web(selected, web_data, period, web_error) + store_panel
        elif selected == "tikhooks2":
            body = render_tikhooks(web_data) + render_web(selected, web_data, period, web_error)
        else:
            body = render_web(selected, web_data, period, web_error) + body
    elif selected not in ("portfolio", "amazon-kdp", "youtube-content"):
        body = render_endoscopy(selected) + render_revenuecat(selected) + render_play(selected) + render_marketing(selected) + body
    if selected == "emergent-vpn":
        body = '<p><a class="refresh" href="/apps/emergent-vpn?customers=1">View Customers</a></p>' + body
    if selected == "hildreth-technology":
        body = ('<section class="panel"><h2>Live website visitors</h2>'
                '<p>Approximate active visitor cities over the last 30 minutes.</p>'
                '<iframe title="Live visitor map" src="/internal/live-visitor-map" '
                'style="width:100%;height:570px;border:0;display:block;max-width:100%"></iframe></section>') + body
    return f"""<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>{html.escape(title)} | Hildreth Technologies</title>{HEAD}<style>{css}</style></head><body><div class="layout"><aside><div class="brand" style="font-size:20px">Hildreth<br><span>Technologies</span></div><nav>{navigation(selected)}</nav></aside><main><header><div><h1>{html.escape(title)}</h1><p>{html.escape(subtitle)}</p></div></header>{body}<footer>Website product status is not confirmation of a live store listing. All customer metrics require authenticated source data. No sample figures appear in the owner console.</footer></main></div></body></html>""".encode("utf-8")

def handler(key, password):
    expected = ("Basic " + base64.b64encode(("owner:" + password).encode()).decode()).encode()
    csrf = hmac.new(password.encode(), b"kdp-report-upload-v1", "sha256").hexdigest()
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass
        def reply(self, status, body, challenge=False, content_type="text/html; charset=utf-8"):
            self.send_response(status)
            self.send_header("Content-Type", content_type)
            self.send_header("Cache-Control", "no-store")
            frame_policy = "frame-ancestors 'self'" if urlsplit(self.path).path == "/internal/live-visitor-map" else "frame-ancestors 'none'"
            self.send_header("Content-Security-Policy", f"default-src 'none'; style-src 'unsafe-inline'; script-src 'self'; worker-src 'self'; manifest-src 'self'; img-src 'self'; frame-src 'self'; {frame_policy}; base-uri 'none'; form-action 'self'")
            self.send_header("X-Content-Type-Options", "nosniff")
            if challenge:
                self.send_header("WWW-Authenticate", 'Basic realm="Hildreth Technologies Owner"')
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
        def do_GET(self):
            asset = ASSETS.get(urlsplit(self.path).path)
            if asset:
                return self.reply(200, asset[1], content_type=asset[0])
            if not hmac.compare_digest(self.headers.get("Authorization", "").encode(), expected):
                return self.reply(401, b"Login required", True)
            parsed = urlsplit(self.path)
            if parsed.path == "/internal/live-visitor-map":
                try:
                    report = realtime_locations()
                except Exception:
                    report = None
                params = parse_qs(parsed.query)
                view = params.get("view", ["auto"])[0]
                zoom = params.get("zoom", ["0"])[0]
                return self.reply(200, render_live_map(report, view=view, zoom=zoom))
            if parsed.path == "/":
                return self.reply(200, render_portfolio())
            if not parsed.path.startswith("/apps/"):
                return self.reply(404, b"Not found")
            selected = parsed.path[len("/apps/"):]
            if selected not in APPS:
                return self.reply(404, b"Not found")
            if selected in ("amazon-kdp", "youtube-content"):
                period = parse_qs(parsed.query).get("period", ["30"])[0]
                if period not in CREATOR_PERIODS:
                    return self.reply(400, b"Invalid date range")
                channel = parse_qs(parsed.query).get("channel", [DEFAULT_CHANNEL])[0]
                if selected == "youtube-content" and channel not in YOUTUBE_CHANNELS:
                    return self.reply(400, b"Invalid YouTube channel")
                return self.reply(200, render_portfolio(selected, period=period, csrf=csrf, channel=channel))
            customer_page = parse_qs(parsed.query).get("customers")
            if customer_page and selected in {'routecast', 'emergent-vpn'}:
                page = customer_page[0]
                if not page.isascii() or not page.isdecimal() or len(page) > 6 or int(page) < 1:
                    return self.reply(400, b"Invalid customer page")
                endpoint = None
                customer_key = key
                if selected == "emergent-vpn":
                    endpoint = os.getenv("EMERGENT_CUSTOMERS_URL", "").strip()
                    customer_key = os.getenv("EMERGENT_CUSTOMERS_KEY", "").strip()
                    if not endpoint.startswith("https://"):
                        return self.reply(503, b"Emergent VPN customer endpoint is not configured")
                if not customer_key:
                    return self.reply(503, b"Customer data credentials are not configured")
                try:
                    params = parse_qs(parsed.query)
                    sort = params.get("sort", ["created_at"])[0]
                    direction = params.get("direction", ["desc"])[0]
                    valid_columns = VPN_CUSTOMER_COLUMNS if selected == "emergent-vpn" else CUSTOMER_COLUMNS
                    if sort not in valid_columns or direction not in {"asc", "desc"}:
                        return self.reply(400, b"Invalid customer sort")
                    return self.reply(200, render_customers(customer_key, int(page), sort, direction, selected, endpoint))
                except HTTPError as error:
                    print(f"Customer request failed: upstream HTTP {error.code}", flush=True)
                    return self.reply(502, f"Customer service returned HTTP {error.code}.".encode())
                except (URLError, TimeoutError):
                    print("Customer request failed: connection error or timeout", flush=True)
                    return self.reply(502, b"Could not connect to the Customer service.")
                except Exception as error:
                    print(f"Customer response could not be displayed: {type(error).__name__}", flush=True)
                    return self.reply(502, b"The backend responded, but its customer data could not be displayed.")
            if selected != "routecast":
                period = parse_qs(parsed.query).get("period", ["30"])[0]
                if period not in PERIODS:
                    return self.reply(400, b"Invalid date range")
                data = None
                failed = False
                if PRODUCT_TYPES[selected] == "Website":
                    try:
                        data = ga4_report(selected, period)
                    except Exception:
                        failed = True
                return self.reply(200, render_portfolio(selected, data, period, failed))
            try:
                if key:
                    data = fetch_stats(key)
                    body = render(data)
                    remember_route(data)
                else:
                    clear_route()
                    body = render()
            except Exception:
                clear_route()
                return self.reply(502, render())
            self.reply(200, body)
        def do_POST(self):
            if not hmac.compare_digest(self.headers.get("Authorization", "").encode(), expected):
                return self.reply(401, b"Login required", True)
            if urlsplit(self.path).path != "/apps/amazon-kdp/import":
                return self.reply(404, b"Not found")
            try:
                content_type = self.headers.get("Content-Type", "")
                length = int(self.headers.get("Content-Length", "0"))
                if not content_type.startswith("multipart/form-data;") or not 0 < length <= MAX_UPLOAD+65536:
                    return self.reply(400, b"Invalid report upload")
                self.connection.settimeout(15)
                payload = self.rfile.read(length)
                if len(payload)!=length:
                    return self.reply(400, b"Incomplete upload")
                msg = BytesParser(policy=policy.default).parsebytes(("Content-Type: "+content_type+"\r\nMIME-Version: 1.0\r\n\r\n").encode()+payload)
                fields = {}
                for part in msg.iter_parts():
                    name = part.get_param("name",header="content-disposition")
                    if name not in ("csrf","kind","start","end","file") or name in fields:
                        return self.reply(400,b"Invalid upload fields")
                    fields[name]=(part.get_filename(),part.get_payload(decode=True))
                if set(fields)!={"csrf","kind","start","end","file"}:
                    return self.reply(400,b"Missing upload fields")
                if not hmac.compare_digest(fields["csrf"][1].decode(),csrf):
                    return self.reply(403,b"Invalid upload token")
                report = parse_report(fields["file"][1],fields["file"][0] or "",fields["kind"][1].decode(),fields["start"][1].decode(),fields["end"][1].decode())
                save_kdp(report)
            except ValueError:
                return self.reply(400,b"Report not imported. Check file type, column headers and complete date coverage. Previous report retained.")
            except Exception:
                return self.reply(503,b"Report not imported. Check storage configuration. Previous report retained.")
            self.send_response(303)
            self.send_header("Location","/apps/amazon-kdp")
            self.send_header("Cache-Control","no-store")
            self.send_header("Content-Length","0")
            self.end_headers()
    return Handler

if __name__ == "__main__":
    hosted = os.getenv("DASHBOARD_HOSTED") == "1"
    key = os.getenv("ADMIN_API_KEY", "") if hosted else (os.getenv("ADMIN_API_KEY") or getpass.getpass("Production ADMIN_API_KEY (optional): "))
    password = os.getenv("DASHBOARD_PASSWORD", "") if hosted else secrets.token_urlsafe(24)
    if len(password) < 24:
        raise SystemExit("A strong DASHBOARD_PASSWORD (at least 24 characters) is required")
    server = ThreadingHTTPServer(("0.0.0.0" if hosted else "127.0.0.1", int(os.getenv("PORT", "8765")) if hosted else 8765), handler(key, password))
    if hosted:
        print("Owner console started; HTTPS reverse proxy required.", flush=True)
    else:
        print("Port 8765: keep PRIVATE. Login: owner. Temporary password: " + password, flush=True)
    vpn_notifications.start()
    try:
        server.serve_forever()
    finally:
        server.server_close()
