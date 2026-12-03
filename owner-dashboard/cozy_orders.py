"""Payhip order events for Cozy Willow Press; no customer PII retained."""
import hashlib
import hmac
import html
import os
import re
from contextlib import contextmanager
from datetime import datetime, timezone, timedelta
from decimal import Decimal

PRODUCT_KEY = "v8ZfH"
TITLE = "Before You Sign That Travel Nurse Contract"
URI = "COZY_ORDERS_MONGO_URI"
KEY = "COZY_PAYHIP_API_KEY"
TOKEN = "COZY_PAYHIP_WEBHOOK_TOKEN"
MAX_BODY = 65536
ORDER_PATH = "/apps/cozy-willow-press"
HOOK_PATH = "/webhooks/payhip/"
ID_RE = re.compile(r"[A-Za-z0-9_-]{1,100}")


def configured():
    return all(os.getenv(k, "").strip() for k in (URI, KEY, TOKEN)) and len(os.getenv(TOKEN, "")) >= 32


def authenticate_path(path):
    token = os.getenv(TOKEN, "")
    return configured() and hmac.compare_digest(path.encode(), (HOOK_PATH+token).encode())


def authenticate_payload(payload):
    signature = payload.get("signature")
    key = os.getenv(KEY, "")
    return bool(key) and isinstance(signature, str) and hmac.compare_digest(
        signature.encode(), hashlib.sha256(key.encode()).hexdigest().encode())


def integer(value, low, high):
    if type(value) is not int or not low <= value <= high:
        raise ValueError("Invalid integer")
    return value


def normalize(payload, now=None):
    """Return only fields needed for reporting; ignore other products/events."""
    now = now or datetime.now(timezone.utc)
    kind = payload.get("type")
    if kind not in ("paid", "refunded"):
        return None
    items = payload.get("items")
    if not isinstance(items, list) or not 0 < len(items) <= 100:
        raise ValueError("Invalid items")
    if any(not isinstance(item, dict) for item in items):
        raise ValueError("Invalid item")
    matching = [item for item in items if item.get("product_key") == PRODUCT_KEY]
    if not matching:
        return None
    transaction = payload.get("id")
    currency = payload.get("currency")
    if not isinstance(transaction, str) or not ID_RE.fullmatch(transaction):
        raise ValueError("Invalid transaction ID")
    if not isinstance(currency, str) or not re.fullmatch(r"[A-Z]{3}",currency):
        raise ValueError("Invalid currency")
    price = integer(payload.get("price"), 0, 10**9)
    quantities = []
    for item in matching:
        q = item.get("quantity")
        if isinstance(q, str) and q.isascii() and q.isdecimal() and len(q) <= 5:
            q = int(q)
        quantities.append(integer(q, 1, 10000))
    # Payhip reports a transaction total, not per-item pricing. Never attribute
    # the whole amount to this book if another product was in the same cart.
    book_only = len(matching) == len(items)
    date_key = "date" if kind == "paid" else "date_refunded"
    stamp = integer(payload.get(date_key), 0, 4102444800)
    event_time = datetime.fromtimestamp(stamp, timezone.utc)
    if event_time > now + timedelta(minutes=10):
        raise ValueError("Event date in future")
    refund = None
    if kind == "refunded":
        refund = integer(payload.get("amount_refunded"), 0, price)
    ident = ("paid:"+transaction if kind == "paid"
             else f"refund:{transaction}:{stamp}:{refund}")
    return {"_id": ident, "transaction": transaction, "kind": kind,
            "event_at": event_time, "received_at": now, "currency": currency,
            "book_only": book_only, "price": price if book_only else None,
            "quantity": sum(quantities), "charged": price > 0,
            "refund": refund if book_only else None,
            "seen": kind != "paid" or price == 0}


@contextmanager
def collection():
    uri = os.getenv(URI, "")
    if not configured() or not uri.startswith(("mongodb://","mongodb+srv://")):
        raise ValueError("Order storage not configured")
    from pymongo import MongoClient, timeout
    with MongoClient(uri, tls=True, tlsAllowInvalidCertificates=False,
                     tlsAllowInvalidHostnames=False, connect=False, maxPoolSize=2,
                     serverSelectionTimeoutMS=3000, connectTimeoutMS=3000,
                     socketTimeoutMS=3000) as client:
        with timeout(8):
            auth = client.admin.command("connectionStatus").get("authInfo",{})
            if len(auth.get("authenticatedUsers",[])) != 1 or auth.get("authenticatedUserRoles",[]) != [{"role":"readWrite","db":"hildreth_owner_cozy"}]:
                raise ValueError("Dedicated order database readWrite role required")
            yield client["hildreth_owner_cozy"]["payhip_events"]


def save_event(event):
    # MongoDB's unique _id enforces idempotency even on concurrent retries.
    from pymongo.errors import DuplicateKeyError
    with collection() as coll:
        try:
            coll.update_one({"_id": event["_id"]}, {"$setOnInsert": event}, upsert=True)
        except DuplicateKeyError:
            pass


def mark_seen(ident):
    if not isinstance(ident, str) or not ident.startswith("paid:") or not ID_RE.fullmatch(ident[5:]):
        raise ValueError("Invalid order")
    with collection() as coll:
        coll.update_one({"_id": ident, "kind": "paid"}, {"$set": {"seen": True}})


def summary():
    paid = {"kind": "paid", "charged": True}
    with collection() as coll:
        total = coll.count_documents(paid, maxTimeMS=2500)
        unread = coll.count_documents({**paid,"seen":False}, maxTimeMS=2500)
        refunds = coll.count_documents({"kind":"refunded"},maxTimeMS=2500)
        gross = list(coll.aggregate([
            {"$match":{**paid,"book_only":True}},
            {"$group":{"_id":"$currency","amount":{"$sum":"$price"}}},
            {"$limit":20}
        ],maxTimeMS=2500))
        rows = list(coll.find({}, {"_id":1,"transaction":1,"kind":1,"event_at":1,
                                  "currency":1,"price":1,"refund":1,"quantity":1,"seen":1,"charged":1})
                    .sort([("seen",1),("event_at",-1),("_id",-1)]).limit(50).max_time_ms(2500))
    return {"total":total,"unread":unread,"refunds":refunds,"gross":gross,"rows":rows}


def unread_count():
    with collection() as coll:
        return coll.count_documents({"kind":"paid","charged":True,"seen":False},maxTimeMS=2500)


def esc(value):
    return html.escape(str(value), quote=True)


def amount(value, currency):
    return "—" if value is None else f"{esc(currency)} {Decimal(value)/100:,.2f}"


def render_orders(csrf=""):
    head = '<section class="panel" style="margin:0 0 18px" id="book-orders"><h2>Direct PDF orders · Payhip</h2>'
    link = '<p><a href="/apps/amazon-kdp">View separate Amazon KDP sales reports</a></p>'
    if not configured():
        return head+'<p class="pending">Payhip order notifications not connected yet. No order count is assumed.</p>'+link+'</section>'
    try:
        d = summary()
    except Exception:
        return head+'<p class="pending">Direct order reporting unavailable. No zero counts are assumed.</p>'+link+'</section>'
    cards = "".join(f'<section class="tile"><small>{label}</small><strong>{value}</strong></section>' for label,value in (
        ("New orders",d["unread"]),("Paid orders received",d["total"]),("Refund events received",d["refunds"])))
    gross = " · ".join(amount(row["amount"],row["_id"]) for row in d["gross"]) or "—"
    rows = []
    for row in d["rows"]:
        paid = row["kind"] == "paid"
        status = ("Paid" if row.get("charged") else "Free") if paid else "Refund reported"
        alert = ""
        if paid and not row.get("seen") and csrf:
            alert = ('<form method="post" action="/apps/cozy-willow-press/orders/seen">'
                     f'<input type="hidden" name="csrf" value="{esc(csrf)}">'
                     f'<input type="hidden" name="id" value="{esc(row["_id"])}">'
                     '<button type="submit">Mark seen</button></form>')
        stamp = row["event_at"].strftime("%Y-%m-%d %H:%M UTC")
        values = [esc(stamp),esc(row["transaction"]),esc(status),esc(row["quantity"]),
                  amount(row.get("price") if paid else row.get("refund"),row["currency"]),alert]
        rows.append("<tr>"+"".join("<td>"+v+"</td>" for v in values)+"</tr>")
    table = '<p>No order events received yet.</p>' if not rows else (
        '<div style="overflow-x:auto"><table style="width:100%;text-align:left"><thead><tr>'
        + "".join("<th>"+v+"</th>" for v in ("Date","Order ID","Status","Book quantity","Reported amount","Notification"))
        + "</tr></thead><tbody>"+"".join(rows)+"</tbody></table></div>")
    return (head+f'<p>{esc(TITLE)} · New orders remain flagged until marked seen.</p>'
            +f'<div class="kpis">{cards}</div><p>Reported gross paid amount (book-only carts, before refunds and fees): {gross}</p>'
            +table+'<p>Latest 50 events, unread paid orders first. Only events received after webhook activation are counted. Amounts for mixed-product carts are not attributed to the book. Refund events are separate, not net revenue. Payhip may include purchases made directly on its product page; website referral is not verified by this feed.</p>'
            +link+'</section>')


def render_alert():
    if not configured():
        return ""
    try:
        count = unread_count()
    except Exception:
        return '<p><a href="/apps/cozy-willow-press#book-orders">Cozy Willow order notifications unavailable</a></p>'
    if count == 0:
        return '<p><a href="/apps/cozy-willow-press#book-orders">Cozy Willow Press orders · No unread orders</a></p>'
    return f'<section class="panel"><h2>New book orders: {count:,}</h2><a class="refresh" href="/apps/cozy-willow-press#book-orders">View Cozy Willow Press orders</a></section>'


ALERT_JS = b"""(() => {
  const panel = document.getElementById('cozy-order-alert');
  if (!panel) return;
  let running = false;
  async function refresh() {
    if (running || document.hidden) return;
    running = true;
    try {
      const response = await fetch('/internal/cozy-order-alert', {cache: 'no-store', credentials: 'same-origin'});
      if (response.ok) panel.innerHTML = await response.text();
      else panel.textContent = 'Order notifications unavailable; refresh or sign in again.';
    } catch (_) {
      panel.textContent = 'Order notifications unavailable; refresh to retry.';
    } finally { running = false; }
  }
  setInterval(refresh, 60000);
  document.addEventListener('visibilitychange', refresh);
})();"""


def alert_panel():
    if not configured():
        return ""
    return ('<div id="cozy-order-alert" aria-live="polite">'+render_alert()+'</div>'
            '<script src="/cozy-order-alert.js" defer></script>')
