"""
RevenueCat integration for RouteCast iOS subscriptions.

The mobile SDK only starts the purchase; entitlement is always decided here by
reading the customer's subscriptions from the RevenueCat REST API v2 with the
server-side secret key. Nothing sent by the client or in a webhook body is
trusted for entitlement.

Android (Google Play) and Stripe/admin accounts are never modified by this
module.
"""
import asyncio
import logging
import os
from datetime import datetime, timezone
from typing import Optional
from urllib.parse import quote

import httpx
from pymongo.errors import DuplicateKeyError

logger = logging.getLogger(__name__)

API_BASE = "https://api.revenuecat.com/v2"
APPLE_STORES = frozenset({"app_store", "mac_app_store"})
APPLE_PRODUCTS = {"routecast_monthly": "monthly", "routecast_annual": "yearly"}
# Providers whose active entitlement must never be overwritten by an Apple sync.
PROTECTED_PROVIDERS = frozenset({"google", "stripe", "admin"})
ACCESS_STATUSES = frozenset({"active", "trialing", "canceling"})
HTTP_TIMEOUT = 10.0
RC_CHECK_TTL_SECONDS = int(os.environ.get("REVENUECAT_CHECK_TTL_SECONDS", "300"))


class RevenueCatUnavailable(Exception):
    """RevenueCat is not configured or could not be reached; never revoke on this."""


def _config() -> tuple[str, str, str]:
    key = os.environ.get("REVENUECAT_API_KEY", "").strip()
    project = os.environ.get("REVENUECAT_PROJECT_ID", "").strip()
    entitlement = os.environ.get("REVENUECAT_ENTITLEMENT_ID", "premium").strip() or "premium"
    return key, project, entitlement


def is_configured() -> bool:
    key, project, _ = _config()
    return bool(key and project)


def _ms_to_dt(value) -> Optional[datetime]:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    return datetime.fromtimestamp(value / 1000, tz=timezone.utc)


async def _get(client: httpx.AsyncClient, path: str, params: Optional[dict] = None) -> Optional[dict]:
    key, _, _ = _config()
    response = await client.get(
        API_BASE + path,
        params=params,
        headers={"Authorization": f"Bearer {key}", "Accept": "application/json"},
    )
    if response.status_code == 404:
        return None
    if response.status_code == 429 or response.status_code >= 500:
        raise RevenueCatUnavailable(f"RevenueCat HTTP {response.status_code}")
    if response.status_code in (401, 403):
        logger.error("[REVENUECAT] API key rejected (HTTP %s); check REVENUECAT_API_KEY", response.status_code)
        raise RevenueCatUnavailable(f"RevenueCat HTTP {response.status_code}")
    response.raise_for_status()
    return response.json()


_product_cache: dict[str, dict] = {}


async def _product(client: httpx.AsyncClient, project: str, product_id: str) -> dict:
    cached = _product_cache.get(product_id)
    if cached:
        return cached
    data = await _get(client, f"/projects/{quote(project, safe='')}/products/{quote(product_id, safe='')}") or {}
    result = {"store_identifier": data.get("store_identifier")}
    if result["store_identifier"]:
        _product_cache[product_id] = result
    return result


async def fetch_apple_subscriptions(app_user_id: str) -> list[dict]:
    """Return the customer's App Store subscriptions, each annotated with `_store_product`."""
    key, project, _ = _config()
    if not (key and project):
        raise RevenueCatUnavailable("RevenueCat is not configured")
    base = f"/projects/{quote(project, safe='')}/customers/{quote(app_user_id, safe='')}/subscriptions"
    items: list[dict] = []
    try:
        async with httpx.AsyncClient(timeout=HTTP_TIMEOUT) as client:
            params: Optional[dict] = {"limit": 100}
            path = base
            for _ in range(10):
                page = await _get(client, path, params)
                if not page:
                    break
                items.extend(page.get("items") or [])
                next_page = page.get("next_page")
                if not next_page:
                    break
                # next_page is a path such as /v2/projects/...; strip the /v2 prefix.
                path = next_page[len("/v2"):] if next_page.startswith("/v2/") else next_page
                params = None
            apple = [s for s in items if s.get("store") in APPLE_STORES]
            for sub in apple:
                if sub.get("product_id"):
                    sub["_store_product"] = (await _product(client, project, sub["product_id"]))["store_identifier"]
            return apple
    except httpx.HTTPError as exc:
        raise RevenueCatUnavailable(f"RevenueCat request failed: {type(exc).__name__}") from exc


def _grants_entitlement(sub: dict, entitlement: str) -> bool:
    """True when the subscription unlocks the configured entitlement.

    RevenueCat lists entitlements on the subscription; when that list is not
    returned we fall back to the two approved App Store product IDs.
    """
    listed = (sub.get("entitlements") or {}).get("items") or []
    if listed:
        return any(item.get("lookup_key") == entitlement for item in listed)
    return sub.get("_store_product") in APPLE_PRODUCTS


def evaluate(subscriptions: list[dict], entitlement: str = "premium") -> Optional[dict]:
    """Reduce RevenueCat subscriptions to the single state RouteCast stores.

    Returns None when the customer has no relevant App Store subscription.
    The subscription that gives access (latest period end first) wins; otherwise
    the most recent one is reported (expired, billing retry, ...).
    """
    relevant = [
        s for s in subscriptions
        if s.get("store") in APPLE_STORES and _grants_entitlement(s, entitlement)
    ]
    if not relevant:
        return None

    def period_end(s):
        return s.get("current_period_ends_at") or s.get("ends_at") or 0

    relevant.sort(key=lambda s: (bool(s.get("gives_access")), period_end(s)), reverse=True)
    sub = relevant[0]

    rc_status = sub.get("status")
    gives_access = bool(sub.get("gives_access"))
    will_not_renew = sub.get("auto_renewal_status") == "will_not_renew"
    # Apple reports a scheduled crossgrade/downgrade (e.g. monthly -> annual at
    # renewal) as "will_change_product"; the subscription still renews, so it is
    # neither "canceling" nor auto-renew off.
    plan_change_pending = gives_access and sub.get("auto_renewal_status") == "will_change_product"
    billing_issue = rc_status in ("in_grace_period", "in_billing_retry")

    if gives_access and rc_status == "trialing":
        status = "trialing"
    elif gives_access and will_not_renew:
        status = "canceling"
    elif gives_access:
        status = "active"
    elif rc_status == "in_billing_retry":
        status = "past_due"
    else:
        status = "expired"

    plan = APPLE_PRODUCTS.get(sub.get("_store_product") or "", "monthly")
    if not sub.get("_store_product"):
        start, end = sub.get("current_period_starts_at"), sub.get("current_period_ends_at")
        if start and end and (end - start) > 60 * 24 * 3600 * 1000:
            plan = "yearly"

    started = _ms_to_dt(sub.get("starts_at"))
    expiration = _ms_to_dt(sub.get("current_period_ends_at") or sub.get("ends_at"))
    return {
        "status": status,
        "is_premium": status in ACCESS_STATUSES,
        "plan": plan,
        "expiration": expiration,
        "started_at": started,
        "environment": "sandbox" if sub.get("environment") == "sandbox" else "production",
        "auto_renew": not will_not_renew and gives_access,
        "billing_issue": billing_issue,
        "plan_change_pending": plan_change_pending,
        "original_transaction_id": str(sub["store_subscription_identifier"]) if sub.get("store_subscription_identifier") else None,
        "revenuecat_status": rc_status,
    }


def decide_write(user: dict, snapshot: dict) -> Optional[str]:
    """Return None to apply the snapshot, otherwise the reason it is skipped."""
    provider = user.get("subscription_provider")
    currently_premium = user.get("subscription_status") in ACCESS_STATUSES or bool(user.get("is_premium"))
    if provider in PROTECTED_PROVIDERS and currently_premium:
        return f"user has an active {provider} entitlement"
    if provider in PROTECTED_PROVIDERS and not snapshot["is_premium"]:
        return "inactive Apple state must not replace another provider's record"
    return None


def _as_utc(value):
    if isinstance(value, datetime) and value.tzinfo is None:
        return value.replace(tzinfo=timezone.utc)
    return value


async def _log(db, user_id: str, action: str, reason: str, now: datetime) -> None:
    try:
        await db.subscription_logs.insert_one({
            "user_id": user_id, "action": action, "reason": reason,
            "admin_action": False, "timestamp": now,
        })
    except Exception:  # logging must never break a sync
        pass


async def sync_user(db, user_id: str, *, source: str, notify: bool = True) -> dict:
    """Pull RevenueCat state for `user_id` and persist it.

    Returns {"found": bool, "applied": bool, "snapshot": dict | None, "message": str}.
    Raises RevenueCatUnavailable without touching the user when RevenueCat cannot be reached.
    """
    user = await db.users.find_one({"user_id": user_id})
    if not user:
        return {"found": False, "applied": False, "snapshot": None, "message": "User not found"}

    _, _, entitlement = _config()
    snapshot = evaluate(await fetch_apple_subscriptions(user_id), entitlement)
    now = datetime.now(timezone.utc)

    if snapshot is None:
        # Absence is not evidence of expiry: legacy StoreKit receipts may not be in RevenueCat.
        await db.users.update_one({"user_id": user_id}, {"$set": {"revenuecat_synced_at": now}})
        return {"found": True, "applied": False, "snapshot": None,
                "message": "No App Store subscription found yet"}

    previous = dict(user)
    skip = decide_write(user, snapshot)
    if skip:
        logger.info("[REVENUECAT] skipped user=%s source=%s reason=%s", user_id, source, skip)
        await db.users.update_one({"user_id": user_id}, {"$set": {"revenuecat_synced_at": now}})
        return {"found": True, "applied": False, "snapshot": snapshot, "message": skip}

    update: dict = {
        "subscription_status": snapshot["status"],
        "is_premium": snapshot["is_premium"],
        "subscription_plan": snapshot["plan"] if snapshot["is_premium"] else "free",
        "subscription_provider": "apple",
        "subscription_expiration": snapshot["expiration"],
        "subscription_environment": snapshot["environment"],
        "subscription_auto_renew": snapshot["auto_renew"],
        "subscription_billing_issue": snapshot["billing_issue"],
        "subscription_plan_change_pending": snapshot["plan_change_pending"],
        "subscription_started_at": snapshot["started_at"],
        "revenuecat_synced_at": now,
        "updated_at": now,
    }
    if snapshot["original_transaction_id"]:
        update["apple_original_transaction_id"] = snapshot["original_transaction_id"]
    if snapshot["status"] == "trialing":
        update["trial_used"] = True
        update["trial_start"] = snapshot["started_at"]
        update["trial_end"] = snapshot["expiration"]
    elif snapshot["is_premium"] and not user.get("trial_used"):
        update["trial_used"] = True

    await db.users.update_one({"user_id": user_id}, {"$set": update})
    await _log(db, user_id, "revenuecat_sync",
               f"{source}: {user.get('subscription_status')} -> {snapshot['status']} ({snapshot['environment']})", now)
    logger.info("[REVENUECAT] synced user=%s source=%s status=%s plan=%s env=%s",
                user_id, source, snapshot["status"], snapshot["plan"], snapshot["environment"])

    if notify:
        await notify_transition(db, previous, snapshot)
    return {"found": True, "applied": True, "snapshot": snapshot, "message": "Subscription synced"}


# ---------------------------------------------------------------- notifications

def transition_event(user: dict, snapshot: dict) -> Optional[str]:
    """Name the customer-visible event implied by moving from the stored state to the snapshot."""
    before = user.get("subscription_status") if user.get("subscription_provider") == "apple" else None
    after = snapshot["status"]
    if before == after and not (snapshot["billing_issue"] and not user.get("subscription_billing_issue")):
        return None
    if snapshot["billing_issue"] and not user.get("subscription_billing_issue"):
        return "billing_issue"
    if after == "trialing":
        return "trial_started"
    if after == "active" and before in (None, "trialing", "expired", "inactive", "canceled", "past_due"):
        return "subscribed" if before != "trialing" else "trial_converted"
    if after == "canceling":
        return "canceled"
    if after == "expired" and before in ACCESS_STATUSES | {"past_due"}:
        return "expired"
    return None


async def notify_transition(db, user: dict, snapshot: dict) -> None:
    event = transition_event(user, snapshot)
    if not event:
        return
    # One notification per subscription, event and period; retries and duplicate webhooks are no-ops.
    period = snapshot["expiration"].isoformat() if snapshot["expiration"] else "none"
    marker = f"{user['user_id']}:{snapshot['original_transaction_id'] or 'unknown'}:{event}:{period}"
    try:
        await db.subscription_notifications.insert_one({"_id": marker, "event": event, "sent_at": datetime.now(timezone.utc)})
    except DuplicateKeyError:
        return
    except Exception as exc:
        logger.warning("[REVENUECAT] notification marker failed user=%s: %s", user.get("user_id"), exc)
        return
    try:
        await asyncio.to_thread(_send_notifications, user, snapshot, event)
    except Exception as exc:
        logger.error("[REVENUECAT] notification failed user=%s event=%s: %s", user.get("user_id"), event, exc)
        try:
            await db.subscription_notifications.delete_one({"_id": marker})
        except Exception:
            pass


def _send_notifications(user: dict, snapshot: dict, event: str) -> None:
    from services import email_service

    sandbox = snapshot["environment"] == "sandbox"
    email, name = user.get("email"), user.get("name")
    # Sandbox purchases come from reviewers and testers; they are reported to the owner only.
    if email and not sandbox:
        if event == "trial_started":
            email_service.send_trial_started_email(email, name, snapshot["plan"])
        elif event in ("subscribed", "trial_converted"):
            email_service.send_subscription_confirmation_email(email, snapshot["plan"], name)
        elif event == "canceled":
            email_service.send_subscription_canceled_email(email, snapshot["expiration"], name)
        elif event == "billing_issue":
            email_service.send_billing_issue_email(email, name)
        elif event == "expired":
            email_service.send_subscription_expired_email(email, name)
    email_service.send_owner_subscription_alert(event, user, snapshot)


# ---------------------------------------------------------------- live re-check

async def refresh_if_stale(db, user: dict) -> bool:
    """Throttled re-sync for Apple users, used by the status endpoint to catch missed webhooks.

    Returns True when state was written. Never raises.
    """
    if user.get("subscription_provider") != "apple" or not is_configured() or RC_CHECK_TTL_SECONDS <= 0:
        return False
    synced = _as_utc(user.get("revenuecat_synced_at"))
    now = datetime.now(timezone.utc)
    if isinstance(synced, datetime) and (now - synced).total_seconds() < RC_CHECK_TTL_SECONDS:
        return False
    expiration = _as_utc(user.get("subscription_expiration"))
    lapsed = isinstance(expiration, datetime) and expiration <= now
    if not lapsed and user.get("subscription_status") in ACCESS_STATUSES:
        return False
    try:
        result = await sync_user(db, user["user_id"], source="status_check")
        return bool(result["applied"])
    except Exception as exc:
        logger.warning("[REVENUECAT] status refresh failed user=%s: %s", user.get("user_id"), exc)
        return False
