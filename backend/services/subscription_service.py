# STRIPE DISABLED - Google Play submission - do not delete
"""
Subscription Service for RouteCast
Handles Stripe subscriptions, Apple/Google receipt verification, and entitlements
"""
import os
import json
import base64
import asyncio
from datetime import datetime, timedelta, timezone
from typing import Optional, Tuple
from motor.motor_asyncio import AsyncIOMotorDatabase
import logging
import httpx
from google.oauth2 import service_account
from google.auth.transport.requests import Request as GoogleAuthRequest

# STRIPE DISABLED - Google Play submission - do not delete
# import stripe

# Initialise Stripe SDK once
_STRIPE_API_KEY = os.environ.get('STRIPE_API_KEY', '')
if _STRIPE_API_KEY:
    # stripe.api_key = _STRIPE_API_KEY  # STRIPE DISABLED
    pass

# Stripe live checks are OFF regardless of STRIPE_API_KEY. The `stripe` import above is disabled,
# so with the key set these branches used to raise NameError (500s on /subscription/status) and the
# "no customer id" guard could revoke a legacy Stripe subscriber's premium without asking Stripe.
# Legacy Stripe customers keep the entitlement already stored on their user record; Google Play,
# Apple/RevenueCat and admin grants are unaffected. Re-enabling needs `import stripe` AND an
# explicit decision, because live checks can revoke access.
_STRIPE_LIVE_CHECKS_ENABLED = False

# How often to re-verify subscription status against Stripe (seconds).
# Set to 0 to disable live checks entirely.
STRIPE_CHECK_TTL_SECONDS = int(os.environ.get('STRIPE_CHECK_TTL_SECONDS', '300'))  # 5 min default

# How often to re-verify a Google Play token against Google API (seconds).
# Applied only when cached status is non-premium (expired/inactive) to restore silently lapsed entitlements.
GOOGLE_CHECK_TTL_SECONDS = int(os.environ.get('GOOGLE_CHECK_TTL_SECONDS', '300'))  # 5 min default

# Statuses that mean the user currently has paid access.
# "canceling" = Stripe active + cancel_at_period_end; user paid for the period.
PREMIUM_STATUSES = frozenset({"active", "trialing", "canceling"})

# Statuses that are definitively not premium (per spec).
NON_PREMIUM_STATUSES = frozenset({
    "canceled", "expired", "incomplete", "incomplete_expired",
    "past_due", "unpaid", "inactive",
})

logger = logging.getLogger(__name__)

GOOGLE_PLAY_SCOPE = "https://www.googleapis.com/auth/androidpublisher"
GOOGLE_PLAY_PACKAGE_NAME = os.environ.get("GOOGLE_PLAY_PACKAGE_NAME", "com.routecast.app")
GOOGLE_PLAY_SERVICE_ACCOUNT_FILE = os.environ.get("GOOGLE_PLAY_SERVICE_ACCOUNT_FILE") or os.environ.get("GOOGLE_APPLICATION_CREDENTIALS")
GOOGLE_PLAY_SERVICE_ACCOUNT_JSON = os.environ.get("GOOGLE_PLAY_SERVICE_ACCOUNT_JSON", "")


def _mask_token(token: str) -> str:
    t = (token or "").strip()
    if len(t) <= 12:
        return "<short>"
    return f"{t[:6]}...{t[-6:]}"


def _load_google_service_account_info() -> Optional[dict]:
    raw_json = (GOOGLE_PLAY_SERVICE_ACCOUNT_JSON or "").strip()
    if raw_json.lower() in {"unset", "placeholder", "null", "none", "{}"}:
        logger.error("GOOGLE_PLAY_SERVICE_ACCOUNT_JSON is present but appears to be a placeholder value")
        raw_json = ""

    if raw_json:
        try:
            return json.loads(raw_json)
        except json.JSONDecodeError:
            try:
                decoded = base64.b64decode(raw_json).decode("utf-8")
                return json.loads(decoded)
            except Exception as e:
                logger.error(f"Invalid GOOGLE_PLAY_SERVICE_ACCOUNT_JSON: {e}")

    if GOOGLE_PLAY_SERVICE_ACCOUNT_FILE:
        try:
            with open(GOOGLE_PLAY_SERVICE_ACCOUNT_FILE, "r", encoding="utf-8") as f:
                return json.load(f)
        except Exception as e:
            logger.error(f"Unable to read Google service account file: {e}")

    return None


def _get_google_access_token() -> str:
    info = _load_google_service_account_info()
    if not info:
        raise RuntimeError("Google Play credentials not configured")

    creds = service_account.Credentials.from_service_account_info(
        info,
        scopes=[GOOGLE_PLAY_SCOPE],
    )
    creds.refresh(GoogleAuthRequest())
    if not creds.token:
        raise RuntimeError("Failed to obtain Google Play access token")
    return creds.token


def _parse_rfc3339(ts: Optional[str]) -> Optional[datetime]:
    if not ts:
        return None
    try:
        return datetime.fromisoformat(ts.replace("Z", "+00:00"))
    except ValueError:
        return None


def _derive_google_plan(payload: dict, fallback_product_id: str) -> str:
    line_items = payload.get("lineItems") or []
    for item in line_items:
        auto_plan = item.get("autoRenewingPlan") or {}
        base_plan_id = (auto_plan.get("basePlanId") or "").lower()
        if any(token in base_plan_id for token in ("annual", "year")):
            return "yearly"
        if any(token in base_plan_id for token in ("monthly", "month")):
            return "monthly"

        product_id = (item.get("productId") or "").lower()
        if any(token in product_id for token in ("annual", "year")):
            return "yearly"
        if any(token in product_id for token in ("monthly", "month")):
            return "monthly"

    product_lower = (fallback_product_id or "").lower()
    if any(token in product_lower for token in ("annual", "year")):
        return "yearly"
    return "monthly"


def _google_payload_has_trial(payload: dict) -> bool:
    line_items = payload.get("lineItems") or []
    for item in line_items:
        offer = item.get("offerDetails") or {}
        offer_id = (offer.get("offerId") or "").lower()
        if "trial" in offer_id:
            return True
        for tag in offer.get("offerTags") or []:
            if "trial" in str(tag).lower():
                return True
    return False


async def _revoke_premium(
    db: AsyncIOMotorDatabase,
    user_id: str,
    reason: str,
    now: datetime,
    clear_sub_id: bool = False,
) -> None:
    """
    Immediately strip premium access from a user and log the reason.
    Used when Stripe confirms there is no valid subscription.
    """
    fields: dict = {
        "is_premium": False,
        "subscription_status": "inactive",
        "subscription_plan": "free",
        "plan": "free",
        "subscription_expiration": None,
        "stripe_status_verified_at": now,
        "updated_at": now,
    }
    if clear_sub_id:
        fields["stripe_subscription_id"] = None

    await db.users.update_one({"user_id": user_id}, {"$set": fields})
    try:
        await db.subscription_logs.insert_one({
            "user_id": user_id,
            "action": "revoked",
            "reason": reason,
            "admin_action": False,
            "timestamp": now,
        })
    except Exception:
        pass
    logger.info(f"[STRIPE] Premium revoked user={user_id} reason={reason}")
SUBSCRIPTION_PRICES = {
    "monthly": {
        "amount": 9.99,
        "stripe_price_id": None,  # Will be set from Stripe dashboard
        "trial_days": 7,
    },
    "yearly": {
        "amount": 59.99,
        "stripe_price_id": None,  # Will be set from Stripe dashboard
        "trial_days": 7,
    }
}

# Trial duration
TRIAL_DAYS = 7


async def check_subscription_status(db: AsyncIOMotorDatabase, user_id: str) -> dict:
    """
    Return authoritative subscription status for a user.

    Premium is derived from Stripe state, not cached DB optimism:
      - 'active'    → premium
      - 'trialing'  → premium (within trial window)
      - 'canceling' → premium UNTIL current_period_end
      - everything else → NOT premium

    A Stripe live-check is performed when the user has a
    stripe_subscription_id and the cached result is older than
    STRIPE_CHECK_TTL_SECONDS.  This catches missed webhooks.
    """
    user = await db.users.find_one({"user_id": user_id})
    if not user:
        return {"status": "inactive", "is_premium": False, "plan": "free",
                "provider": None, "expiration": None}

    now = datetime.now(timezone.utc)
    status = user.get("subscription_status", "inactive")
    expiration = user.get("subscription_expiration")
    provider = user.get("subscription_provider", "")
    stripe_sub_id = user.get("stripe_subscription_id")
    stripe_customer_id = user.get("stripe_customer_id")
    is_db_premium = user.get("is_premium", False)

    # Normalise expiration timezone
    if expiration and isinstance(expiration, datetime):
        if expiration.tzinfo is None:
            expiration = expiration.replace(tzinfo=timezone.utc)

    # ── Guard: Stripe provider, DB says premium, but NO subscription ID ──────
    # This is the exact failure mode when a Stripe subscription is fully deleted
    # and no webhook updated the DB (or was never linked at all).  We must not
    # trust DB optimism when we can ask Stripe directly.
    if _STRIPE_LIVE_CHECKS_ENABLED and is_db_premium and provider == "stripe" and not stripe_sub_id and _STRIPE_API_KEY:
        # Try to find any live subscription for this customer in Stripe.
        found_sub_id: Optional[str] = None
        if stripe_customer_id:
            try:
                subs = stripe.Subscription.list(  # type: ignore[attr-defined]
                    customer=stripe_customer_id, limit=10
                )
                for s in (subs.get("data") or []):
                    if s.get("status") in ("active", "trialing", "past_due"):
                        found_sub_id = s["id"]
                        break
            except Exception as _e:
                logger.warning(f"[STRIPE GUARD] list subs failed user={user_id}: {_e}")
                # API error — don't revoke; fall through with DB cached value
                found_sub_id = "_api_error_"
        if found_sub_id and found_sub_id != "_api_error_":
            # Link the rediscovered subscription ID, then fall through to live-check
            stripe_sub_id = found_sub_id
            await db.users.update_one(
                {"user_id": user_id},
                {"$set": {"stripe_subscription_id": stripe_sub_id, "updated_at": now}},
            )
            logger.info(f"[STRIPE GUARD] Re-linked sub {stripe_sub_id} to user={user_id}")
        elif found_sub_id != "_api_error_":
            # Stripe confirms: no subscription exists → revoke immediately
            reason = (
                "no_subscription_found_for_customer" if stripe_customer_id
                else "stripe_provider_no_customer_id"
            )
            await _revoke_premium(db, user_id, reason, now)
            return {
                "status": "inactive", "is_premium": False, "plan": "free",
                "provider": provider, "expiration": None,
            }
    if _STRIPE_LIVE_CHECKS_ENABLED and stripe_sub_id and _STRIPE_API_KEY and STRIPE_CHECK_TTL_SECONDS > 0:
        verified_at = user.get("stripe_status_verified_at")
        if isinstance(verified_at, datetime) and verified_at.tzinfo is None:
            verified_at = verified_at.replace(tzinfo=timezone.utc)
        age_seconds = (
            (now - verified_at).total_seconds() if verified_at else STRIPE_CHECK_TTL_SECONDS + 1
        )
        if age_seconds > STRIPE_CHECK_TTL_SECONDS:
            try:
                sub = stripe.Subscription.retrieve(stripe_sub_id)  # type: ignore[attr-defined]
                s_status = sub["status"]          # active, trialing, canceled, past_due …
                s_period_end = sub.get("current_period_end")       # Unix timestamp
                s_cancel_at_period_end = sub.get("cancel_at_period_end", False)

                # Map Stripe status → internal status
                if s_status == "active" and s_cancel_at_period_end:
                    internal = "canceling"
                else:
                    internal = s_status  # active, trialing, canceled, past_due, unpaid, …

                # Refresh expiration from Stripe
                if s_period_end:
                    expiration = datetime.fromtimestamp(s_period_end, tz=timezone.utc)

                # Determine is_premium from live Stripe data
                if internal in ("active", "trialing"):
                    live_premium = True
                elif internal == "canceling" and expiration and expiration > now:
                    live_premium = True
                else:
                    live_premium = False

                # Persist updated state back to DB
                db_update: dict = {
                    "subscription_status": internal,
                    "is_premium": live_premium,
                    "stripe_status_verified_at": now,
                    "updated_at": now,
                }
                if expiration:
                    db_update["subscription_expiration"] = expiration
                if not live_premium:
                    # Also clear the plan if fully lapsed
                    if internal not in ("canceling",):
                        db_update["subscription_plan"] = "free"

                await db.users.update_one({"user_id": user_id}, {"$set": db_update})
                status = internal
                logger.info(
                    f"[STRIPE LIVE] user={user_id} stripe_status={s_status} "
                    f"internal={internal} is_premium={live_premium}"
                )
            except stripe.error.InvalidRequestError as e:  # type: ignore[attr-defined]
                # Stripe says this subscription ID does not exist.
                # This is definitive — revoke premium immediately.
                logger.warning(
                    f"[STRIPE LIVE] Sub {stripe_sub_id} not found — "
                    f"revoking premium for user={user_id}: {e}"
                )
                await _revoke_premium(db, user_id, f"stripe_sub_not_found:{stripe_sub_id}", now,
                                      clear_sub_id=True)
                return {
                    "status": "inactive", "is_premium": False, "plan": "free",
                    "provider": provider, "expiration": None,
                }
            except Exception as e:
                # Transient network / API error — fall through to DB-cached value.
                logger.warning(f"[STRIPE LIVE] check failed for user={user_id}: {e}")

    # ── Google Play live re-verify (catches missed/delayed renewal webhooks) ──
    # Only fires when provider is Google, a token is stored, and the cached
    # status is non-premium. This restores valid subscribers without re-purchase.
    google_purchase_token = user.get("google_purchase_token")
    if (
        provider == "google"
        and google_purchase_token
        and status in NON_PREMIUM_STATUSES
        and GOOGLE_CHECK_TTL_SECONDS > 0
    ):
        google_verified_at = user.get("google_status_verified_at")
        if isinstance(google_verified_at, datetime) and google_verified_at.tzinfo is None:
            google_verified_at = google_verified_at.replace(tzinfo=timezone.utc)
        google_age = (
            (now - google_verified_at).total_seconds()
            if google_verified_at
            else GOOGLE_CHECK_TTL_SECONDS + 1
        )
        if google_age > GOOGLE_CHECK_TTL_SECONDS:
            try:
                product_id = user.get("google_product_id", "")
                g_result = await verify_google_receipt(
                    purchase_token=google_purchase_token,
                    product_id=product_id,
                    package_name=GOOGLE_PLAY_PACKAGE_NAME,
                )
                g_verified = g_result.get("verified_with_google", False)
                g_valid = g_result.get("valid", False)
                g_status = g_result.get("subscription_status", status)
                g_expiration = g_result.get("expiration")
                g_plan = g_result.get("plan", "free")
                g_is_premium = g_valid and g_status in PREMIUM_STATUSES

                db_update: dict = {"google_status_verified_at": now, "updated_at": now}
                if g_verified and g_valid:
                    # Google confirmed active entitlement — write full state.
                    db_update["subscription_status"] = g_status
                    db_update["is_premium"] = g_is_premium
                    db_update["subscription_plan"] = g_plan
                    if g_expiration:
                        db_update["subscription_expiration"] = g_expiration
                elif g_verified and not g_valid:
                    # Google was reached but reported invalid/expired.
                    # Rule: verification failure → preserve existing subscription state.
                    # Only update the cache timestamp so we re-verify on next TTL cycle.
                    logger.info(
                        "[GOOGLE LIVE] verification skipped — preserving existing state "
                        "user=%s google_status=%s",
                        user_id,
                        g_status,
                    )
                # g_verified=False: couldn't reach Google — only timestamps written (safe)

                await db.users.update_one({"user_id": user_id}, {"$set": db_update})

                logger.info(
                    "[GOOGLE LIVE] user=%s g_verified=%s g_valid=%s g_status=%s g_is_premium=%s",
                    user_id, g_verified, g_valid, g_status, g_is_premium,
                )

                if g_verified and g_valid:
                    status = g_status
                    expiration = g_expiration if g_expiration else expiration
            except Exception as _g_err:
                logger.warning("[GOOGLE LIVE] check failed user=%s: %s", user_id, _g_err)

    # ── RevenueCat re-sync for Apple users (renewals/expiry without a webhook) ─
    if provider == "apple":
        from services import revenuecat_service
        if await revenuecat_service.refresh_if_stale(db, user):
            refreshed = await db.users.find_one({"user_id": user_id}) or user
            user = refreshed
            status = refreshed.get("subscription_status", status)
            expiration = refreshed.get("subscription_expiration")
            if isinstance(expiration, datetime) and expiration.tzinfo is None:
                expiration = expiration.replace(tzinfo=timezone.utc)

    # ── Local expiration check (catches period rollovers without a webhook) ─
    if expiration and isinstance(expiration, datetime):
        if expiration.tzinfo is None:
            expiration = expiration.replace(tzinfo=timezone.utc)
        # Any of the "still paid" statuses should expire when the period ends.
        # Guard: never downgrade if an active trial window exists — the user may
        # still have earned access even if subscription_expiration has passed.
        if expiration < now and status in PREMIUM_STATUSES:
            trial_end_db = user.get("trial_end")
            if trial_end_db and isinstance(trial_end_db, datetime):
                if trial_end_db.tzinfo is None:
                    trial_end_db = trial_end_db.replace(tzinfo=timezone.utc)
            else:
                trial_end_db = None
            within_trial = trial_end_db is not None and trial_end_db > now
            if not within_trial:
                await db.users.update_one(
                    {"user_id": user_id},
                    {"$set": {
                        "subscription_status": "expired",
                        "is_premium": False,
                        "subscription_plan": "free",
                        "updated_at": now,
                    }},
                )
                status = "expired"

    # Derive is_premium: canceling is premium only while period is still valid
    if status == "canceling":
        is_premium = bool(expiration and expiration > now)
    else:
        is_premium = status in PREMIUM_STATUSES

    # ── Trial-end safety net ─────────────────────────────────────────────────
    # If status checks above concluded is_premium=False but the user has an
    # unexpired trial_end, they still have earned access (trial granted on
    # purchase; verification may have lagged or failed transiently).
    if not is_premium:
        trial_end_db = user.get("trial_end")
        if trial_end_db and isinstance(trial_end_db, datetime):
            if trial_end_db.tzinfo is None:
                trial_end_db = trial_end_db.replace(tzinfo=timezone.utc)
            if trial_end_db > now:
                is_premium = True
                status = "trialing"
                logger.info(
                    "[SUBSCRIPTION] trial_end safety net activated user=%s trial_end=%s",
                    user_id,
                    trial_end_db,
                )

    return {
        "status": status,
        "is_premium": is_premium,
        "plan": user.get("subscription_plan", "free"),
        "provider": user.get("subscription_provider"),
        "expiration": expiration,
    }


async def start_trial(db: AsyncIOMotorDatabase, user_id: str) -> Tuple[bool, str]:
    """Start a free trial for a user"""
    user = await db.users.find_one({"user_id": user_id})
    if not user:
        return False, "User not found"

    if user.get("trial_used", False):
        return False, "Trial already used"

    now = datetime.now(timezone.utc)
    trial_end = now + timedelta(days=TRIAL_DAYS)

    await db.users.update_one(
        {"user_id": user_id},
        {"$set": {
            "subscription_status": "trialing",
            "subscription_plan": "monthly",  # Trial gives monthly features
            "trial_used": True,
            "trial_start": now,
            "trial_end": trial_end,
            "subscription_expiration": trial_end,
            "updated_at": now
        }}
    )

    return True, f"Trial started. Expires in {TRIAL_DAYS} days."


async def activate_subscription(
    db: AsyncIOMotorDatabase,
    user_id: str,
    plan: str,
    provider: str,
    duration_days: Optional[int] = None,
    stripe_subscription_id: Optional[str] = None,
    stripe_customer_id: Optional[str] = None,
    apple_transaction_id: Optional[str] = None,
    google_purchase_token: Optional[str] = None,
    subscription_status_override: Optional[str] = None,
    expiration_override: Optional[datetime] = None,
) -> bool:
    """Activate a subscription for a user"""
    now = datetime.now(timezone.utc)

    # Use JWS/receipt-derived expiration when available (e.g. Apple trial = 7 d)
    if expiration_override:
        expiration = expiration_override
    elif duration_days:
        expiration = now + timedelta(days=duration_days)
    else:
        # Default durations
        if plan == "monthly":
            expiration = now + timedelta(days=30)
        elif plan == "yearly":
            expiration = now + timedelta(days=365)
        else:
            expiration = now + timedelta(days=30)

    # Use receipt-derived status (e.g. "trialing") when available; default "active"
    resolved_status = subscription_status_override or "active"

    update_data = {
        "subscription_status": resolved_status,
        "is_premium": True,       # explicit — don't rely on derived value at /auth/me
        "subscription_plan": plan,
        "subscription_provider": provider,
        "subscription_expiration": expiration,
        "updated_at": now
    }

    if stripe_subscription_id:
        update_data["stripe_subscription_id"] = stripe_subscription_id
    if stripe_customer_id:
        update_data["stripe_customer_id"] = stripe_customer_id
    if apple_transaction_id:
        update_data["apple_original_transaction_id"] = apple_transaction_id
    if google_purchase_token:
        update_data["google_purchase_token"] = google_purchase_token

    result = await db.users.update_one(
        {"user_id": user_id},
        {"$set": update_data}
    )

    return result.modified_count > 0


async def cancel_subscription(db: AsyncIOMotorDatabase, user_id: str, reason: Optional[str] = None) -> bool:
    """Cancel a subscription (access continues until expiration)"""
    now = datetime.now(timezone.utc)

    result = await db.users.update_one(
        {"user_id": user_id},
        {"$set": {
            "subscription_status": "canceled",
            "updated_at": now
        }}
    )

    if reason:
        await db.subscription_logs.insert_one({
            "user_id": user_id,
            "action": "cancel",
            "reason": reason,
            "timestamp": now
        })

    return result.modified_count > 0


async def revoke_subscription(db: AsyncIOMotorDatabase, user_id: str, reason: Optional[str] = None) -> bool:
    """Immediately revoke subscription access"""
    now = datetime.now(timezone.utc)

    result = await db.users.update_one(
        {"user_id": user_id},
        {"$set": {
            "is_premium": False,
            "subscription_status": "inactive",
            "subscription_plan": "free",
            "plan": "free",
            "subscription_expiration": None,
            "stripe_status_verified_at": now,
            "updated_at": now,
        }}
    )

    await db.subscription_logs.insert_one({
        "user_id": user_id,
        "action": "revoke",
        "reason": reason or "admin_revoke",
        "admin_action": True,
        "timestamp": now,
    })

    return result.modified_count > 0


async def grant_subscription(
    db: AsyncIOMotorDatabase,
    user_id: str,
    plan: str,
    duration_days: int,
    reason: Optional[str] = None
) -> bool:
    """Admin: Grant subscription to a user"""
    success = await activate_subscription(
        db=db,
        user_id=user_id,
        plan=plan,
        provider="admin",
        duration_days=duration_days
    )

    if success:
        now = datetime.now(timezone.utc)
        await db.subscription_logs.insert_one({
            "user_id": user_id,
            "action": "grant",
            "plan": plan,
            "duration_days": duration_days,
            "reason": reason,
            "admin_action": True,
            "timestamp": now
        })

    return success


# ==================== Apple Receipt Verification ====================

async def verify_apple_receipt(receipt_data: str, product_id: str) -> dict:
    """
    Verify Apple In-App Purchase using StoreKit 2 JWS signed transaction.
    `receipt_data` is the JWS from expo-iap's purchaseToken field on iOS
    (a base64url-encoded header.payload.signature JWT from Apple).

    NOTE: This implementation decodes the JWS payload without verifying the
    cryptographic signature. For TestFlight/sandbox this is sufficient.
    Full ECDSA signature verification against Apple's certificate chain should
    be added before App Store production launch.
    """
    VALID_PRODUCTS = frozenset({"routecast_monthly", "routecast_annual"})

    if not receipt_data:
        return {
            "valid": False,
            "message": "No receipt data provided",
            "subscription_status": "inactive",
            "expiration": None,
        }

    try:
        parts = receipt_data.split(".")
        if len(parts) < 2:
            return {
                "valid": False,
                "message": "Invalid JWS format (expected header.payload.signature)",
                "subscription_status": "inactive",
                "expiration": None,
            }
        payload_b64 = parts[1]
        # base64url may omit padding — restore it
        padding = 4 - len(payload_b64) % 4
        if padding != 4:
            payload_b64 += "=" * padding
        payload_json = base64.urlsafe_b64decode(payload_b64).decode("utf-8")
        payload = json.loads(payload_json)
    except Exception as exc:
        logger.error("Failed to decode Apple JWS payload: %s", exc)
        return {
            "valid": False,
            "message": "Failed to decode Apple receipt",
            "subscription_status": "inactive",
            "expiration": None,
        }

    jws_product_id = payload.get("productId", "")
    resolved_product_id = jws_product_id or product_id

    if resolved_product_id and resolved_product_id not in VALID_PRODUCTS:
        logger.warning("Apple receipt unknown product: %s", resolved_product_id)
        return {
            "valid": False,
            "message": f"Unknown product: {resolved_product_id}",
            "subscription_status": "inactive",
            "expiration": None,
        }

    # expiresDate is milliseconds since epoch in StoreKit 2 JWS payloads
    expires_ms = payload.get("expiresDate")
    expiration = None
    subscription_status = "active"
    if expires_ms:
        expiration = datetime.fromtimestamp(expires_ms / 1000, tz=timezone.utc)
        if expiration < datetime.now(timezone.utc):
            subscription_status = "expired"

    # offerType 1 = introductory offer (free trial)
    offer_type = payload.get("offerType")
    if offer_type == 1 and subscription_status == "active":
        subscription_status = "trialing"

    plan = "yearly" if "annual" in resolved_product_id.lower() else "monthly"

    # Prefer originalTransactionId for idempotent storage
    original_transaction_id = (
        payload.get("originalTransactionId")
        or payload.get("originalTransactionIdentifier")
        or payload.get("transactionId")
        or payload.get("transactionIdentifier")
    )

    environment = payload.get("environment", "Production")
    logger.info(
        "Apple JWS decoded: product=%s env=%s status=%s expires=%s plan=%s",
        resolved_product_id,
        environment,
        subscription_status,
        expiration,
        plan,
    )

    return {
        "valid": subscription_status in ("active", "trialing"),
        "message": "Apple receipt verified",
        "subscription_status": subscription_status,
        "expiration": expiration,
        "plan": plan,
        "transaction_id": original_transaction_id,
    }


# ==================== Google Play Receipt Verification ====================

async def verify_google_receipt(purchase_token: str, product_id: str, package_name: str) -> dict:
    """
    Verify Google Play subscription token against subscriptionsv2.get.
    Returns normalized status for backend entitlement updates.
    """
    now = datetime.now(timezone.utc)
    token = (purchase_token or "").strip()
    prod = (product_id or "").strip()
    incoming_pkg = (package_name or "").strip()
    pkg = GOOGLE_PLAY_PACKAGE_NAME
    if incoming_pkg and incoming_pkg != pkg:
        logger.warning(
            "Google verify package mismatch: incoming=%s configured=%s; using configured package",
            incoming_pkg,
            pkg,
        )

    logger.info(
        "Google verify start product_id=%s package=%s token=%s creds_json_set=%s creds_file_set=%s",
        prod,
        pkg,
        _mask_token(token),
        bool((GOOGLE_PLAY_SERVICE_ACCOUNT_JSON or "").strip()),
        bool((GOOGLE_PLAY_SERVICE_ACCOUNT_FILE or "").strip()),
    )

    if not token or not prod:
        return {
            "valid": False,
            "message": "Missing Google purchase token or product ID",
            "subscription_status": "inactive",
            "expiration": None,
            "plan": "free",
            "verified_with_google": False,
            "error_code": "malformed_payload",
        }

    try:
        # Offload the blocking Google OAuth token exchange to a thread with a
        # hard timeout so a slow/stale token can never hang the event loop.
        access_token = await asyncio.wait_for(
            asyncio.to_thread(_get_google_access_token), timeout=8.0
        )
    except asyncio.TimeoutError:
        logger.error(
            "Google Play auth timed out product_id=%s package=%s token=%s",
            prod,
            pkg,
            _mask_token(token),
        )
        return {
            "valid": False,
            "message": "Google Play verification timed out",
            "subscription_status": "inactive",
            "expiration": None,
            "plan": "free",
            "verified_with_google": False,
            "error_code": "google_auth_timeout",
        }
    except Exception as e:
        logger.error(
            "Google Play auth failure product_id=%s package=%s token=%s reason=%s",
            prod,
            pkg,
            _mask_token(token),
            e,
        )
        return {
            "valid": False,
            "message": "Google Play credentials not configured",
            "subscription_status": "inactive",
            "expiration": None,
            "plan": "free",
            "verified_with_google": False,
            "error_code": "credentials_unavailable",
        }

    url = (
        f"https://androidpublisher.googleapis.com/androidpublisher/v3/"
        f"applications/{pkg}/purchases/subscriptionsv2/tokens/{token}"
    )

    try:
        async with httpx.AsyncClient(timeout=20.0) as client:
            resp = await client.get(
                url,
                headers={
                    "Authorization": f"Bearer {access_token}",
                    "Accept": "application/json",
                },
            )

        if resp.status_code == 404:
            return {
                "valid": False,
                "message": "Purchase token not found in Google Play",
                "subscription_status": "expired",
                "expiration": None,
                "plan": "free",
                "verified_with_google": True,
                "error_code": None,
            }

        if resp.status_code >= 400:
            logger.error(
                "Google Play verify HTTP failure status=%s product_id=%s package=%s token=%s body=%s",
                resp.status_code,
                prod,
                pkg,
                _mask_token(token),
                resp.text[:400],
            )
            return {
                "valid": False,
                "message": "Google Play verification failed",
                "subscription_status": "inactive",
                "expiration": None,
                "plan": "free",
                "verified_with_google": False,
                "error_code": "google_api_error",
            }

        payload = resp.json()
    except Exception as e:
        logger.error(
            "Google Play verification request failed product_id=%s package=%s token=%s reason=%s",
            prod,
            pkg,
            _mask_token(token),
            e,
        )
        return {
            "valid": False,
            "message": "Unable to verify Google Play purchase",
            "subscription_status": "inactive",
            "expiration": None,
            "plan": "free",
            "verified_with_google": False,
            "error_code": "network_or_parse_error",
        }

    line_items = payload.get("lineItems") or []
    expiries = [_parse_rfc3339(item.get("expiryTime")) for item in line_items]
    expiries = [dt for dt in expiries if dt]
    expiration = max(expiries) if expiries else None

    google_state = (payload.get("subscriptionState") or "").upper()
    entitled = False
    status = "inactive"

    if google_state in {
        "SUBSCRIPTION_STATE_ACTIVE",
        "SUBSCRIPTION_STATE_IN_GRACE_PERIOD",
        "SUBSCRIPTION_STATE_ON_HOLD",
        "SUBSCRIPTION_STATE_PAUSED",
    }:
        entitled = True
        status = "active"
    elif google_state == "SUBSCRIPTION_STATE_CANCELED":
        if expiration and expiration > now:
            entitled = True
            status = "active"
        else:
            status = "expired"
    elif google_state == "SUBSCRIPTION_STATE_EXPIRED":
        status = "expired"
    else:
        if expiration and expiration > now:
            entitled = True
            status = "active"

    if expiration and expiration <= now:
        entitled = False
        status = "expired"

    if entitled and _google_payload_has_trial(payload):
        status = "trialing"

    plan = _derive_google_plan(payload, prod)

    logger.info(
        "Google verify result valid=%s status=%s plan=%s expiration=%s product_id=%s package=%s token=%s google_state=%s",
        entitled,
        status,
        plan if entitled else "free",
        expiration.isoformat() if isinstance(expiration, datetime) else None,
        prod,
        pkg,
        _mask_token(token),
        google_state,
    )

    return {
        "valid": entitled,
        "message": "Google Play subscription verified" if entitled else "No active Google Play entitlement",
        "subscription_status": status,
        "expiration": expiration,
        "plan": plan if entitled else "free",
        "verified_with_google": True,
        "error_code": None,
        "linked_purchase_token": payload.get("linkedPurchaseToken"),
    }


# ==================== Stripe Webhook Handling ====================

async def handle_stripe_subscription_event(
    db: AsyncIOMotorDatabase,
    event_type: str,
    subscription_data: dict,
    customer_id: str
) -> bool:
    """Handle Stripe subscription webhook events"""

    # Find user by Stripe customer ID
    user = await db.users.find_one({"stripe_customer_id": customer_id})
    if not user:
        logger.warning(f"No user found for Stripe customer: {customer_id}")
        return False

    user_id = user["user_id"]
    now = datetime.now(timezone.utc)

    if event_type == "customer.subscription.created":
        # New subscription created
        plan = "yearly" if "year" in subscription_data.get("plan", {}).get("interval", "") else "monthly"
        await activate_subscription(
            db=db,
            user_id=user_id,
            plan=plan,
            provider="stripe",
            stripe_subscription_id=subscription_data.get("id")
        )
        return True

    elif event_type == "customer.subscription.updated":
        # Subscription updated (could be upgrade/downgrade)
        status = subscription_data.get("status")
        if status == "active":
            plan = "yearly" if "year" in subscription_data.get("plan", {}).get("interval", "") else "monthly"
            await activate_subscription(
                db=db,
                user_id=user_id,
                plan=plan,
                provider="stripe",
                stripe_subscription_id=subscription_data.get("id")
            )
        elif status in ["past_due", "unpaid"]:
            await db.users.update_one(
                {"user_id": user_id},
                {"$set": {"subscription_status": "past_due", "updated_at": now}}
            )
        return True

    elif event_type == "customer.subscription.deleted":
        # Subscription canceled or expired
        await db.users.update_one(
            {"user_id": user_id},
            {"$set": {
                "subscription_status": "expired",
                "stripe_subscription_id": None,
                "updated_at": now
            }}
        )
        return True

    elif event_type == "invoice.payment_succeeded":
        # Payment successful - extend subscription
        # The subscription.updated event will handle the actual update
        return True

    elif event_type == "invoice.payment_failed":
        # Payment failed
        await db.users.update_one(
            {"user_id": user_id},
            {"$set": {"subscription_status": "past_due", "updated_at": now}}
        )
        return True

    return False
