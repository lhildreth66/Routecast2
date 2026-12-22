"""Read-only YouTube analytics and owner-imported KDP report snapshots."""
import csv
import html
import io
import json
import os
import re
import zipfile
from collections import defaultdict
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal, InvalidOperation
from threading import Lock
from time import monotonic
from urllib.parse import urlencode
from urllib.request import Request, urlopen

from google.oauth2.credentials import Credentials
from google.auth.transport.requests import Request as GoogleRequest
from pymongo import MongoClient
from openpyxl import load_workbook

BOOKS = ("Little Cozy Escapes", "Mighty Machines Coloring Book", "Eli’s Firetruck", "Before You Sign That Travel Nurse Contract")
# Each channel uses its own refresh token and verified identity. Keep legacy Boparoo settings.
YOUTUBE_CHANNELS = {
    "boparoo": ("Boparoo Buddies", "@BoparooBuddies", "YOUTUBE"),
    "routecast": ("RouteCast Weather", "", "YOUTUBE_ROUTECAST"),
    "unfortunately-alive": ("Unfortunately Alive", "@UnfortunatelyAliveStories", "YOUTUBE_UNFORTUNATELY_ALIVE"),
    "travel-nursing": ("Travel Nursing Secrets", "@TravelNursingSecretsRN", "YOUTUBE_TRAVEL_NURSING"),
    "viral-recipes": ("Viral Bites Daily (Recipes)", "", "YOUTUBE_VIRAL_RECIPES"),
}
DEFAULT_CHANNEL = "boparoo"
INITIAL_VIDEO_ID = "SEXedd-UnO4"
YT_ENV = ("YOUTUBE_CLIENT_ID", "YOUTUBE_CLIENT_SECRET", "YOUTUBE_REFRESH_TOKEN")
YT_SCOPES = ["https://www.googleapis.com/auth/youtube.readonly",
             "https://www.googleapis.com/auth/yt-analytics.readonly"]
CACHE = {}
LOCK = Lock()
MAX_UPLOAD = 8 * 1024 * 1024
PERIODS = {"7": 7, "30": 30, "90": 90, "365": 365}
SHEETS = {"orders": {"orders", "orders report", "orders processed"},
          "royalties": {"paperback royalty", "paperback royalties", "royalties estimator", "royalties"}}

def esc(v):
    return html.escape(str(v), quote=True)

def tile(label, value, detail):
    return '<section class="tile"><small>'+esc(label)+'</small><strong>'+esc(value)+'</strong><span>'+esc(detail)+'</span></section>'

def table(headers, rows):
    if not rows:
        return '<p>No rows returned for this report.</p>'
    return '<div style="overflow:auto"><table style="border-collapse:collapse;width:100%;text-align:left"><thead><tr>'+''.join('<th style="padding:10px;border-bottom:1px solid #dce4ef">'+esc(h)+'</th>' for h in headers)+'</tr></thead><tbody>'+''.join('<tr>'+''.join('<td style="padding:10px;border-bottom:1px solid #edf1f6">'+esc(c)+'</td>' for c in row)+'</tr>' for row in rows)+'</tbody></table></div>'

def panel(title, body):
    return '<section class="panel" style="margin-bottom:16px"><h2>'+esc(title)+'</h2>'+body+'</section>'

def configured_youtube(channel=DEFAULT_CHANNEL):
    prefix = YOUTUBE_CHANNELS[channel][2]
    fields = ("CLIENT_ID", "CLIENT_SECRET", "REFRESH_TOKEN")
    if channel != DEFAULT_CHANNEL:
        fields += ("CHANNEL_ID",)
    return all(os.getenv(prefix+"_"+field, "").strip() for field in fields)

def api(url, token, params):
    req = Request(url+"?"+urlencode(params), headers={"Authorization":"Bearer "+token, "Accept":"application/json"})
    with urlopen(req, timeout=8) as response:
        return json.load(response)

def refresh_token(channel=DEFAULT_CHANNEL):
    prefix = YOUTUBE_CHANNELS[channel][2]
    scopes = YT_SCOPES + (["https://www.googleapis.com/auth/yt-analytics-monetary.readonly"] if os.getenv(prefix+"_MONETARY") == "1" else [])
    credentials = Credentials(None, refresh_token=os.environ[prefix+"_REFRESH_TOKEN"],
                              token_uri="https://oauth2.googleapis.com/token",
                              client_id=os.environ[prefix+"_CLIENT_ID"], client_secret=os.environ[prefix+"_CLIENT_SECRET"],
                              scopes=scopes)
    transport = GoogleRequest()
    def bounded(*args, **kwargs):
        kwargs["timeout"] = 8
        return transport(*args, **kwargs)
    credentials.refresh(bounded)
    return credentials.token

def youtube_report(period="30", channel_key=DEFAULT_CHANNEL):
    if period not in PERIODS or channel_key not in YOUTUBE_CHANNELS:
        raise ValueError("Invalid period or channel")
    prefix = YOUTUBE_CHANNELS[channel_key][2]
    if not configured_youtube(channel_key):
        return None
    with LOCK:
        cached = CACHE.get(("youtube", channel_key, period))
    if cached and monotonic()-cached[0] < 300:
        return cached[1]
    token = refresh_token(channel_key)
    channel_data = api("https://www.googleapis.com/youtube/v3/channels",token,
                       {"part":"snippet,statistics,contentDetails","mine":"true"})
    channels = channel_data.get("items",[])
    if len(channels) != 1:
        raise ValueError("Expected one authorized YouTube channel")
    channel = channels[0]
    expected = os.getenv(prefix+"_CHANNEL_ID","").strip()
    if expected and channel["id"] != expected:
        raise ValueError("Wrong YouTube channel")
    video_meta = {}
    def load_video_meta(ids):
        for i in range(0,len(ids),50):
            v = api("https://www.googleapis.com/youtube/v3/videos",token,{"part":"snippet,statistics","id":",".join(ids[i:i+50])})
            video_meta.update({item["id"]:item for item in v.get("items",[])
                               if item.get("snippet",{}).get("channelId") == channel["id"]})
    # Verify the original Short before showing any data; retrieve current counts
    # before querying historical analytics, which can lag or be unavailable.
    uploads = channel.get("contentDetails",{}).get("relatedPlaylists",{}).get("uploads")
    recent = []
    if uploads:
        page = api("https://www.googleapis.com/youtube/v3/playlistItems",token,
                   {"part":"contentDetails","playlistId":uploads,"maxResults":50})
        recent = [item["contentDetails"]["videoId"] for item in page.get("items",[])]
    current_ids = list(dict.fromkeys(([INITIAL_VIDEO_ID] if channel_key == DEFAULT_CHANNEL else [])+recent))
    load_video_meta(current_ids)
    if channel_key == DEFAULT_CHANNEL and INITIAL_VIDEO_ID not in video_meta:
        raise ValueError("Authorized channel does not own the initial Boparoo Buddies video")
    # The API has no channel-level current like count. Sum only the identified
    # recent videos, and explicitly label this limited coverage.
    counts = [video_meta.get(ident,{}).get("statistics",{}).get("likeCount") for ident in current_ids]
    current_likes = sum(int(v) for v in counts) if counts and all(v is not None for v in counts) else None
    end = date.today()
    start = end - timedelta(days=PERIODS[period]-1)
    metrics = "views,estimatedMinutesWatched,averageViewDuration,likes,subscribersGained,subscribersLost,shares"
    params = {"ids":"channel==MINE","startDate":start.isoformat(),"endDate":end.isoformat(),"metrics":metrics}
    url = "https://youtubeanalytics.googleapis.com/v2/reports"
    historical_errors = []
    def historical(label, query):
        try:
            return api(url,token,query)
        except Exception:
            historical_errors.append(label)
            return {}
    totals_report = historical("summary",params)
    totals = dict(zip(metrics.split(","),totals_report["rows"][0])) if totals_report.get("rows") else {}
    daily = historical("daily activity",dict(params,dimensions="day",sort="day",metrics="views,estimatedMinutesWatched"))
    videos = historical("video analytics",dict(params,dimensions="video",sort="-views",maxResults=50))
    rows = videos.get("rows",[])
    missing = list(dict.fromkeys(row[0] for row in rows if row[0] not in video_meta))
    if missing:
        try:
            load_video_meta(missing)
        except Exception:
            historical_errors.append("older video details")
    revenue = None
    if os.getenv(prefix+"_MONETARY") == "1":
        r = historical("revenue",dict(params,metrics="estimatedRevenue",currency="USD"))
        if r.get("rows"):
            revenue = r["rows"][0][0]
    data = {"channel":channel,"totals":totals,"daily":daily.get("rows",[]),"videos":rows,"meta":video_meta,
            "current_likes":current_likes,"current_like_video_count":len(current_ids),
            "historical_errors":historical_errors,"revenue":revenue,"start":start.isoformat(),"end":end.isoformat(),
            "stamp":datetime.now(timezone.utc).isoformat(timespec="seconds")}
    with LOCK:
        CACHE[("youtube",channel_key,period)] = (monotonic(),data)
    return data

def render_youtube(period="30", channel_key=DEFAULT_CHANNEL):
    if channel_key not in YOUTUBE_CHANNELS or period not in PERIODS:
        raise ValueError("Invalid period or channel")
    label, handle, prefix = YOUTUBE_CHANNELS[channel_key]
    def channel_link(key, title):
        return '<a class="refresh" style="display:inline-block;margin:4px" href="/apps/youtube-content?'+esc(urlencode({"channel":key,"period":period}))+'">'+esc(title)+'</a>'
    selector = '<div style="margin-bottom:16px">'+''.join(channel_link(key, info[0]+(" (selected)" if key==channel_key else "")) for key, info in YOUTUBE_CHANNELS.items())+'</div>'
    filters = '<p>'+ " · ".join('<a href="/apps/youtube-content?'+esc(urlencode({"channel":channel_key,"period":p}))+'">'+p+' days</a>' for p in PERIODS)+'</p>'
    intro = selector+'<h2>'+esc(label)+'</h2>'
    if handle:
        intro += '<p><a href="https://www.youtube.com/'+esc(handle)+'" target="_blank" rel="noopener noreferrer">'+esc(handle)+'</a></p>'
    try:
        d = youtube_report(period, channel_key)
    except Exception:
        return intro+filters+panel("YouTube reports unavailable",'<p>Check the authorized channel identity, API permissions and quota. No zeroes are inferred.</p>')
    if d is None:
        return intro+filters+panel("Connect YouTube",'<p>This channel is listed but not connected. Authorize '+esc(label)+' with its own read-only OAuth credentials and verified channel ID. Once configured, this page retrieves real analytics on demand.</p>')
    totals=d["totals"]; stats=d["channel"].get("statistics",{})
    def val(k):
        return totals.get(k,"—")
    current = "".join(tile(label,value,detail) for label,value,detail in [
        ("Lifetime channel views",stats.get("viewCount","—"),"Latest available YouTube Data API count"),
        ("Likes on listed recent videos",d["current_likes"] if d["current_likes"] is not None else "—",f"Current likes across {d['current_like_video_count']} listed videos"),
        ("Channel subscribers",stats.get("subscriberCount","—") if not stats.get("hiddenSubscriberCount") else "—","Current channel count"),
        ("Published videos",stats.get("videoCount","—"),"Public videos")])
    cards = "".join(tile(label,value,detail) for label,value,detail in [
        ("Views",val("views"),"Processed selected period"),("Watch minutes",val("estimatedMinutesWatched"),"Processed selected period"),
        ("Average view duration",val("averageViewDuration"),"Seconds"),("Likes",val("likes"),"Processed selected period"),
        ("Shares",val("shares"),"Processed selected period"),
        ("Subscribers gained",val("subscribersGained"),"Processed selected period"),("Subscribers lost",val("subscribersLost"),"Processed selected period"),
        ("Estimated revenue","—" if d["revenue"] is None else f"USD {d['revenue']:,.2f}","Not cash received")])
    videos=[]
    for row in d["videos"]:
        ident=row[0]; item=d["meta"].get(ident,{})
        stats_item=item.get("statistics",{})
        videos.append([item.get("snippet",{}).get("title",ident),row[1],row[2],row[3],row[4],row[7] if len(row)>7 else "—",stats_item.get("viewCount","—"),stats_item.get("likeCount","—")])
    reported={row[0] for row in d["videos"]}
    for ident,item in d["meta"].items():
        if ident not in reported:
            videos.append([item.get("snippet",{}).get("title",ident),"—","—","—","—","—",item.get("statistics",{}).get("viewCount","—"),item.get("statistics",{}).get("likeCount","—")])
    warning = '<p>Some historical reports are unavailable. Current channel and video statistics remain visible.</p>' if d["historical_errors"] else ''
    return (intro+'<p>'+esc(d["channel"]["snippet"]["title"])+' · Retrieved '+esc(d["stamp"])+' (cached up to five minutes)</p>'
            +'<h2>Current performance</h2><p>Latest available counts from YouTube Data API; not filtered by date. Shares are only available through processed analytics.</p>'
            +'<div class="kpis">'+current+'</div>'
            +'<h2>Historical analytics</h2>'+filters+'<p>Requested '+esc(d["start"])+' to '+esc(d["end"])+'. Processed analytics may lag behind current counts; missing values are shown as —.</p>'
            +warning+'<div class="kpis">'+cards+'</div>'
            +panel("Videos (top 50 by period views and recent uploads)",table(["Video","Period views","Watch minutes","Avg. seconds","Period likes","Period shares","Lifetime views","Current likes"],videos))
            +panel("Daily viewing activity",table(["Day","Views","Watch minutes"],d["daily"]))
            +'<p>YouTube analytics may lag and may omit restricted or unavailable metrics. Lifetime figures are not period totals. Made-for-kids restrictions remain in effect.</p>')

def normalized(v):
    return re.sub(r"[^a-z0-9]+"," ",str(v or "").lower()).strip()

# KDP's empty Royalties Estimator workbook contains only these nine headings.
# Match the full workbook signature, not arbitrary blank or single-column files.
EMPTY_ESTIMATOR = {
    "report definitions": "Report", "summary": "Date",
    "combined sales": "Royalty Date", "ebook royalty": "Royalty Date",
    "paperback royalty": "Royalty Date", "hardcover royalty": "Royalty Date",
    "orders processed": "Date", "ebook orders placed": "Date", "kenp": "Date",
}

def empty_estimator(wb):
    sheets = {normalized(s): s for s in wb.sheetnames}
    if len(wb.sheetnames) != len(EMPTY_ESTIMATOR) or sheets.keys() != EMPTY_ESTIMATOR.keys():
        return False
    for name, heading in EMPTY_ESTIMATOR.items():
        ws = wb[sheets[name]]
        if ws.max_row != 1 or ws.max_column != 1 or ws.cell(1, 1).value != heading:
            return False
    return True

def source_rows(raw, filename, kind):
    if not raw or len(raw)>MAX_UPLOAD:
        raise ValueError("Report exceeds size limit or is empty")
    if filename.lower().endswith(".csv"):
        return list(csv.reader(io.StringIO(raw.decode("utf-8-sig"))))
    if not filename.lower().endswith(".xlsx"):
        raise ValueError("Use the original CSV or XLSX report")
    with zipfile.ZipFile(io.BytesIO(raw)) as archive:
        if sum(f.file_size for f in archive.infolist()) > 80*1024*1024 or len(archive.infolist())>200:
            raise ValueError("Workbook too large")
    wb=load_workbook(io.BytesIO(raw),read_only=True,data_only=True,keep_links=False)
    try:
        if empty_estimator(wb):
            # None is reserved for a recognized empty estimator workbook.
            return None
        matches=[s for s in wb.sheetnames if normalized(s) in SHEETS[kind]]
        if len(matches)!=1:
            if len(wb.sheetnames)!=1:
                raise ValueError("Select a workbook with one recognized report sheet")
            matches=wb.sheetnames
        ws=wb[matches[0]]
        if ws.max_row and ws.max_row>100000 or ws.max_column and ws.max_column>100:
            raise ValueError("Workbook too large")
        return list(ws.values)
    finally:
        wb.close()

def parse_day(v):
    if isinstance(v,datetime):
        return v.date()
    if isinstance(v,date):
        return v
    return date.fromisoformat(str(v).strip()[:10])

def number(v,integer=False):
    try:
        n=Decimal(str(v).replace(",","").strip())
    except (InvalidOperation,ValueError):
        raise ValueError("Invalid numeric value")
    if not n.is_finite() or abs(n)>Decimal("1000000000") or integer and n!=n.to_integral_value():
        raise ValueError("Invalid numeric value")
    return int(n) if integer else n

def parse_report(raw, filename, kind, start, end):
    if kind not in SHEETS:
        raise ValueError("Invalid report type")
    start,end=parse_day(start),parse_day(end)
    if start>end or end>date.today() or (end-start).days>3660:
        raise ValueError("Invalid report coverage")
    rows=source_rows(raw,filename,kind)
    if rows is None:
        return {"kind":kind,"start":start.isoformat(),"end":end.isoformat(),"rows":[],
                "stamp":datetime.now(timezone.utc).isoformat(timespec="seconds"),
                "empty_estimator":True}
    aliases={"title":("title","book title"),"asin":("asin","asin isbn","isbn"),
             "marketplace":("marketplace",),"day":("date","order date","royalty date"),
             "paid":("paid units",),"free":("free units",),
             "sold":("units sold",),"refunded":("units refunded",),"net":("net units sold",),
             "currency":("currency",),"royalty":("royalty","royalties","total royalty","total royalties","estimated royalties","total earnings")}
    required=("title","asin","marketplace","day","paid","free") if kind=="orders" else ("title","asin","marketplace","sold","refunded","net","currency","royalty")
    indices=None; data=[]
    for i,row in enumerate(rows[:15]):
        labels=[normalized(c) for c in row]
        ix={k:next((j for j,h in enumerate(labels) if h in names),None) for k,names in aliases.items()}
        if all(ix[k] is not None for k in required):
            indices=ix; data=rows[i+1:]; break
    if indices is None:
        raise ValueError("Report headers not recognized; use the official unmodified report")
    result=[]
    for row in data:
        if not any(v is not None and str(v).strip() for v in row):
            continue
        def get(k):
            j=indices[k]
            return row[j] if j is not None and j<len(row) else None
        ident=str(get("asin") or "").strip()
        title=str(get("title") or "").strip()
        if not re.fullmatch(r"[A-Za-z0-9-]{10,20}",ident) or not title:
            raise ValueError("Invalid title or ASIN/ISBN")
        market=str(get("marketplace") or "").strip()
        if not market or len(market)>100 or len(title)>500:
            raise ValueError("Invalid marketplace or title")
        item={"title":title,"asin":ident,"market":market}
        if get("day") is not None:
            day=parse_day(get("day"))
            if not start<=day<=end:
                raise ValueError("A report date is outside the declared range")
            item["day"]=day.isoformat()
        if kind=="orders":
            if "day" not in item:
                raise ValueError("Missing order date")
            item.update(paid=number(get("paid"),True),free=number(get("free"),True))
            if item["paid"]<0 or item["free"]<0:
                raise ValueError("Negative order units")
        else:
            item.update(sold=number(get("sold"),True),refunded=number(get("refunded"),True),net=number(get("net"),True))
            if item["sold"]-item["refunded"]!=item["net"]:
                raise ValueError("Net units mismatch")
            cur=str(get("currency") or "").strip().upper()
            if not re.fullmatch(r"[A-Z]{3}",cur):
                raise ValueError("Invalid currency")
            item.update(currency=cur,royalty=str(number(get("royalty"))))
        result.append(item)
    return {"kind":kind,"start":start.isoformat(),"end":end.isoformat(),"rows":result,
            "stamp":datetime.now(timezone.utc).isoformat(timespec="seconds")}

def kdp_configured():
    return bool(os.getenv("KDP_MONGO_URI","").strip())

def kdp_collection(client):
    return client["hildreth_owner_publishing"]["kdp_report_snapshots"]

def save_kdp(report):
    if not kdp_configured():
        raise ValueError("KDP storage is not configured")
    if len(json.dumps(report).encode())>12*1024*1024:
        raise ValueError("Report too large for storage")
    with LOCK, MongoClient(os.environ["KDP_MONGO_URI"],serverSelectionTimeoutMS=3000,connectTimeoutMS=3000,socketTimeoutMS=5000) as client:
        coll=kdp_collection(client)
        previous=coll.find_one({"_id":report["kind"]},{"start":1,"end":1,"rows":{"$slice":1}})
        if previous and previous.get("rows") and report.get("empty_estimator"):
            raise ValueError("Empty estimator cannot replace a previously populated report")
        if previous and (report["start"]>previous["start"] or report["end"]<previous["end"]):
            raise ValueError("New export must cover the complete previously imported date range")
        coll.replace_one({"_id":report["kind"]},dict(report,_id=report["kind"]),upsert=True)
        CACHE.pop("kdp",None)

def kdp_reports():
    if not kdp_configured():
        return {}
    with LOCK:
        entry=CACHE.get("kdp")
    if entry and monotonic()-entry[0]<300:
        return entry[1]
    with MongoClient(os.environ["KDP_MONGO_URI"],serverSelectionTimeoutMS=3000,connectTimeoutMS=3000,socketTimeoutMS=5000) as client:
        reports={r["kind"]:r for r in kdp_collection(client).find({"_id":{"$in":["orders","royalties"]}})}
    with LOCK:
        CACHE["kdp"]=(monotonic(),reports)
    return reports

def kdp_summary(reports):
    orders=reports.get("orders")
    royalties=reports.get("royalties")
    books={}
    daily=defaultdict(int); markets=defaultdict(int); currencies=defaultdict(Decimal)
    def record(row):
        key=row["asin"]
        return books.setdefault(key,{"title":row["title"],"paid":0,"sold":0,"refunds":0,"net":0,"amounts":defaultdict(Decimal)})
    if orders:
        for r in orders["rows"]:
            b=record(r); b["paid"]+=r["paid"]
            daily[r["day"]]+=r["paid"]; markets[r["market"]]+=r["paid"]
    if royalties:
        for r in royalties["rows"]:
            b=record(r); b["sold"]+=r["sold"]; b["refunds"]+=r["refunded"]; b["net"]+=r["net"]
            amount=Decimal(r["royalty"]); b["amounts"][r["currency"]]+=amount; currencies[r["currency"]]+=amount
    return books,daily,markets,currencies

def money(amounts):
    return ", ".join(f"{c} {n:,.2f}" for c,n in sorted(amounts.items())) or "—"

def render_kdp(csrf=""):
    try:
        reports=kdp_reports()
    except Exception:
        return panel("Publishing reports unavailable","<p>Check the dedicated KDP database connection.</p>")
    orders=reports.get("orders"); royalties=reports.get("royalties")
    books,daily,markets,currencies=kdp_summary(reports)
    rows=[]
    for ident,b in sorted(books.items(),key=lambda x:x[1]["title"]):
        rows.append([b["title"],ident,b["paid"] if orders else "—",b["sold"] if royalties else "—",b["refunds"] if royalties else "—",b["net"] if royalties else "—",money(b["amounts"])])
    registered="<p>Registered publishing titles: "+esc(" · ".join(BOOKS))+". Books are matched by ASIN/ISBN from the actual export; all future titles appear when reported.</p>"
    if not orders or not royalties:
        missing = " and ".join(label for label, report in (("orders",orders),("royalties",royalties)) if not report)
        registered += panel("KDP data not imported", '<p>Missing '+esc(missing)+' report. No live KDP feed is connected; dashes do not mean zero sales. <a href="https://kdpreports.amazon.com/" target="_blank" rel="noopener noreferrer">Open KDP Reports</a> to download your original reports, then import below.</p>')
    cards='<div class="kpis">'+tile("Paid orders",sum(daily.values()) if orders else "—","Imported order report coverage")+tile("Net units sold",sum(b["net"] for b in books.values()) if royalties else "—","Imported royalty report coverage")+tile("Reported royalties",money(currencies) if currencies else ("0 (no royalty rows)" if royalties else "—"),"Currencies kept separate; not payouts")+'</div>'
    coverage="".join('<p>'+esc(k.title())+': '+esc(r["start"])+' to '+esc(r["end"])+' · imported '+esc(r["stamp"])+(' · Empty KDP estimator; date coverage declared by owner, not embedded in workbook.' if r.get("empty_estimator") else '')+'</p>' for k,r in reports.items())
    form=""
    if kdp_configured() and csrf:
        form='<form method="post" action="/apps/amazon-kdp/import" enctype="multipart/form-data"><input type="hidden" name="csrf" value="'+esc(csrf)+'"><p><label>Report <select name="kind"><option value="orders">Orders report</option><option value="royalties">Paperback royalty report</option></select></label></p><p><label>Export start <input type="date" name="start" required></label> <label>Export end <input type="date" name="end" required></label></p><p><input type="file" name="file" accept=".csv,.xlsx" required></p><button class="refresh" type="submit">Import KDP report</button></form>'
    else:
        form='<p>Configure dedicated persistent KDP storage before importing.</p>'
    instructions='<p>Export the complete history for all titles and marketplaces from Amazon KDP. Upload the original Orders report and a separate paperback royalty report. A recognized empty Royalties Estimator workbook may be imported for both types using the same file; enter the actual export date range and only use a complete all-books, all-marketplaces export. Each import replaces its previous full snapshot, rather than adding duplicate sales. Export date ranges must encompass prior coverage. Verify that both reports have matching coverage before comparing units. Amazon reports shipped print books, not pending orders. No live API is connected.</p>'
    months=defaultdict(int)
    for day,count in daily.items():
        months[day[:7]]+=count
    per_title_month=defaultdict(int)
    if orders:
        for row in orders["rows"]:
            per_title_month[(row["day"][:7],row["title"],row["asin"])]+=row["paid"]
    royalty_month=defaultdict(Decimal)
    if royalties:
        for row in royalties["rows"]:
            if "day" in row:
                royalty_month[(row["day"][:7],row["title"],row["currency"])]+=Decimal(row["royalty"])
    return registered+coverage+cards+panel("Book performance",table(["Title","ASIN/ISBN","Paid orders","Units sold","Refunds","Net units","Royalties"],rows))+panel("Daily paid orders",table(["Date","Paid orders"],sorted(daily.items(),reverse=True)))+panel("Monthly paid orders",table(["Month","Paid orders"],sorted(months.items(),reverse=True)))+panel("Monthly orders by title",table(["Month","Title","ASIN/ISBN","Paid orders"],[(*k,v) for k,v in sorted(per_title_month.items(),reverse=True)]))+panel("Monthly royalties by title (when royalty dates supplied)",table(["Month","Title","Currency","Reported royalties"],[(*k,str(v)) for k,v in sorted(royalty_month.items(),reverse=True)]))+panel("Orders by marketplace",table(["Marketplace","Paid orders"],sorted(markets.items())))+panel("Import Amazon reports",instructions+form)

def portfolio_snapshot(product):
    with LOCK:
        if product=="youtube-content":
            metrics, sources = [], []
            for key, (label, handle, prefix) in YOUTUBE_CHANNELS.items():
                if not configured_youtube(key):
                    continue
                sources.append(label)
                e=CACHE.get(("youtube",key,"30"))
                if e and monotonic()-e[0]<300 and "views" in e[1]["totals"]:
                    metrics.append((label+" views · 30 days",str(e[1]["totals"]["views"])))
            return metrics,sources
        e=CACHE.get("kdp")
        if e and monotonic()-e[0]<300:
            reports=e[1]; books,daily,markets,amounts=kdp_summary(reports)
            metrics=[]
            if "orders" in reports:
                metrics.append(("Paid orders · imported coverage",str(sum(daily.values()))))
            if amounts:
                metrics.append(("Royalties · imported coverage",money(amounts)))
            return metrics,["KDP report import"]
        return [],["KDP report import"] if kdp_configured() else []
