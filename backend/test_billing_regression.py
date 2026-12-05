"""Regression guard for the backend deployed for iOS build 23 + the released Android 1.0.179 (251).

Covers what had NO handler-level tests before: the RevenueCat and Google Play webhooks and the
first-purchase verification call, plus the guarantees this change must keep: paid subscribers keep
access (with or without STRIPE_API_KEY), signup still succeeds when the new poll token cannot be
stored, and /auth/me is a strict superset of what older apps read.
"""
import base64
import itertools
import json
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

import pytest
from fastapi import HTTPException

from models.user import GoogleReceiptVerifyRequest
from routers import auth as auth_router
from routers import subscription as sub
from services import revenuecat_service as rc
from services import subscription_service as svc

FUT = datetime(2099, 1, 1, tzinfo=timezone.utc)
PAST = datetime(2000, 1, 1, tzinfo=timezone.utc)


class _Users:
    def __init__(self, *docs):
        self.docs = [dict(d) for d in docs]
        self.writes = []

    async def find_one(self, query, projection=None):
        return next((dict(d) for d in self.docs if all(d.get(k) == v for k, v in query.items())), None)

    async def update_one(self, query, update, *a, **k):
        doc = next((d for d in self.docs if all(d.get(key) == v for key, v in query.items())), None)
        if doc is not None:
            doc.update(update.get("$set", {}))
        self.writes.append(update.get("$set", {}))
        return SimpleNamespace(modified_count=1 if doc is not None else 0, matched_count=1 if doc is not None else 0)


class _Other:
    async def find_one(self, *a, **k):
        return None

    async def insert_one(self, *a, **k):
        return SimpleNamespace(inserted_id=1)

    async def update_one(self, *a, **k):
        return SimpleNamespace(modified_count=0)


class _DB:
    def __init__(self, *docs):
        self.users = _Users(*docs)

    def __getattr__(self, name):
        return _Other()


def _request(db, headers=None, body=None, raw_json_error=False):
    async def _json():
        if raw_json_error:
            raise ValueError("bad json")
        return body

    return SimpleNamespace(
        app=SimpleNamespace(state=SimpleNamespace(db=db)),
        headers=headers or {},
        json=_json,
        url=SimpleNamespace(path="/api/subscription/x"),
        query_params={},
    )


# ───────────────────────── RevenueCat webhook ─────────────────────────

@pytest.mark.asyncio
async def test_revenuecat_webhook_rejects_missing_or_wrong_secret(monkeypatch):
    monkeypatch.delenv("REVENUECAT_WEBHOOK_AUTH", raising=False)
    with pytest.raises(HTTPException) as e:
        await sub.revenuecat_webhook(_request(_DB(), {"authorization": "anything"}, {"event": {}}))
    assert e.value.status_code == 401          # unset secret rejects everything, as documented
    monkeypatch.setenv("REVENUECAT_WEBHOOK_AUTH", "s3cret")
    for headers in ({}, {"authorization": "wrong"}):
        with pytest.raises(HTTPException) as e:
            await sub.revenuecat_webhook(_request(_DB(), headers, {"event": {}}))
        assert e.value.status_code == 401


@pytest.mark.asyncio
async def test_revenuecat_webhook_syncs_the_matching_user_from_any_id_it_carries(monkeypatch):
    monkeypatch.setenv("REVENUECAT_WEBHOOK_AUTH", "s3cret")
    calls = []

    async def fake_sync(db, user_id, *, source, notify=True):
        calls.append((user_id, source))
        return {}

    monkeypatch.setattr(sub.revenuecat_service, "sync_user", fake_sync)
    db = _DB({"user_id": "u1"})
    headers = {"authorization": "s3cret"}
    for event in (
        {"type": "RENEWAL", "app_user_id": "u1"},
        {"type": "CANCELLATION", "app_user_id": "$RCAnonymousID:x", "original_app_user_id": "u1"},
        {"type": "PRODUCT_CHANGE", "app_user_id": "$RCAnonymousID:y", "aliases": ["nope", "u1"]},
    ):
        out = await sub.revenuecat_webhook(_request(db, headers, {"event": event}))
        assert out == {"received": True, "matched": True}
    assert calls == [("u1", "webhook:RENEWAL"), ("u1", "webhook:CANCELLATION"), ("u1", "webhook:PRODUCT_CHANGE")]


@pytest.mark.asyncio
async def test_revenuecat_webhook_unknown_user_invalid_json_and_outage(monkeypatch):
    monkeypatch.setenv("REVENUECAT_WEBHOOK_AUTH", "s3cret")
    headers = {"authorization": "s3cret"}
    synced = []

    async def fake_sync(db, user_id, *, source, notify=True):
        synced.append(user_id)

    monkeypatch.setattr(sub.revenuecat_service, "sync_user", fake_sync)
    out = await sub.revenuecat_webhook(_request(_DB(), headers, {"event": {"app_user_id": "ghost"}}))
    assert out == {"received": True, "matched": False} and synced == []

    with pytest.raises(HTTPException) as e:
        await sub.revenuecat_webhook(_request(_DB(), headers, raw_json_error=True))
    assert e.value.status_code == 400

    async def unavailable(db, user_id, *, source, notify=True):
        raise rc.RevenueCatUnavailable("down")

    monkeypatch.setattr(sub.revenuecat_service, "sync_user", unavailable)
    with pytest.raises(HTTPException) as e:
        await sub.revenuecat_webhook(_request(_DB({"user_id": "u1"}), headers, {"event": {"app_user_id": "u1"}}))
    assert e.value.status_code == 502            # non-2xx so RevenueCat retries


# ───────────────────────── Google Play RTDN webhook ─────────────────────────

def _pubsub(notification):
    return {"message": {"data": base64.b64encode(json.dumps(notification).encode()).decode()}}


def _renewal(token="NEW-TOKEN"):
    return {"packageName": "com.routecast.app", "subscriptionNotification": {
        "notificationType": 2, "purchaseToken": token, "subscriptionId": "routecast_vs1"}}


def _google_user(**over):
    d = {"user_id": "u1", "subscription_provider": "google", "subscription_status": "active", "subscription_plan": "monthly",
         "is_premium": True, "google_purchase_token": "OLD-TOKEN", "subscription_expiration": FUT}
    d.update(over)
    return d


def _google_ok(plan="monthly"):
    return {"valid": True, "verified_with_google": True, "subscription_status": "active", "plan": plan,
            "expiration": FUT, "message": "ok", "linked_purchase_token": "OLD-TOKEN"}


@pytest.mark.asyncio
async def test_google_webhook_always_acknowledges_and_ignores_junk(monkeypatch):
    db = _DB(_google_user())
    never = []

    async def boom(*a, **k):
        never.append(1)
        return _google_ok()

    monkeypatch.setattr(sub, "verify_google_receipt", boom)
    for req in (
        _request(db, raw_json_error=True),
        _request(db, body={}),
        _request(db, body={"message": {"data": ""}}),
        _request(db, body={"message": {"data": "!!notbase64!!"}}),
        _request(db, body=_pubsub({"testNotification": {"version": "1.0"}})),
        _request(db, body=_pubsub({"packageName": "x"})),
        _request(db, body=_pubsub({"subscriptionNotification": {"notificationType": 2}})),
    ):
        assert await sub.google_play_webhook(req) == {"received": True}
    assert never == [] and db.users.writes == []


@pytest.mark.asyncio
async def test_google_webhook_renewal_chains_through_the_linked_token_and_keeps_access(monkeypatch):
    db = _DB(_google_user())

    async def fake_verify(token, product_id, package):
        assert product_id == "routecast_vs1"
        return _google_ok("yearly")

    monkeypatch.setattr(sub, "verify_google_receipt", fake_verify)
    assert await sub.google_play_webhook(_request(db, body=_pubsub(_renewal()))) == {"received": True}
    doc = db.users.docs[0]
    assert doc["google_purchase_token"] == "NEW-TOKEN"      # newest token stored so future renewals chain
    assert doc["subscription_plan"] == "yearly" and doc["is_premium"] is True and doc["subscription_status"] == "active"
    assert all(w.get("is_premium", True) is True for w in db.users.writes)


@pytest.mark.asyncio
async def test_google_webhook_never_lowers_access_when_google_is_unreachable_or_inconclusive(monkeypatch):
    for result in (
        {"valid": False, "verified_with_google": False, "message": "api down", "error_code": 503},
        {"valid": False, "verified_with_google": True, "subscription_status": "inactive", "plan": "free", "expiration": None, "message": "x"},
    ):
        db = _DB(_google_user(trial_end=PAST))
        before = dict(db.users.docs[0])

        async def fake_verify(*a, _r=result, **k):
            return _r

        monkeypatch.setattr(sub, "verify_google_receipt", fake_verify)
        await sub.google_play_webhook(_request(db, body=_pubsub(_renewal())))
        doc = db.users.docs[0]
        for key in ("is_premium", "subscription_status", "subscription_plan", "subscription_expiration"):
            assert doc[key] == before[key], key


@pytest.mark.asyncio
async def test_google_webhook_for_an_unknown_token_changes_nothing(monkeypatch):
    db = _DB(_google_user())

    async def fake_verify(*a, **k):
        return {**_google_ok(), "linked_purchase_token": "ALSO-UNKNOWN"}

    monkeypatch.setattr(sub, "verify_google_receipt", fake_verify)
    await sub.google_play_webhook(_request(db, body=_pubsub(_renewal("SOMEONE-ELSE"))))
    assert db.users.writes == [] and db.users.docs[0]["google_purchase_token"] == "OLD-TOKEN"


# ───────────────────────── verify/google (what Android 251 calls) ─────────────────────────

@pytest.mark.asyncio
async def test_first_google_purchase_grants_premium_as_before(monkeypatch):
    db = _DB({"user_id": "u1", "email": "a@b.com", "subscription_status": "inactive", "is_premium": False})

    async def fake_verify(token, product_id, package):
        return {"valid": True, "verified_with_google": True, "subscription_status": "trialing", "plan": "monthly",
                "expiration": FUT, "message": "ok"}

    monkeypatch.setattr(sub, "verify_google_receipt", fake_verify)
    data = GoogleReceiptVerifyRequest(purchase_token="T-1", product_id="routecast_vs1", package_name="com.routecast.app")
    resp = await sub.verify_google_purchase(data, _request(db), current_user={"sub": "u1"})
    doc = db.users.docs[0]
    assert resp.valid is True
    assert doc["is_premium"] is True and doc["subscription_status"] == "trialing" and doc["subscription_plan"] == "monthly"
    assert doc["subscription_provider"] == "google" and doc["google_purchase_token"] == "T-1"


# ───────────────────────── paid subscribers keep access ─────────────────────────

def _matrix_user(provider, status, premium, exp, sub_id, cust):
    d = {"user_id": "u1", "email": "a@b.com", "subscription_provider": provider, "subscription_status": status,
         "is_premium": premium, "subscription_plan": "monthly", "subscription_expiration": exp, "trial_end": FUT, "trial_used": True}
    if sub_id:
        d["stripe_subscription_id"] = sub_id
    if cust:
        d["stripe_customer_id"] = cust
    if provider == "google":
        d["google_purchase_token"] = "tok"
    return d


@pytest.mark.asyncio
@pytest.mark.parametrize("stripe_key", ["", "sk_test_configured"])
async def test_no_customer_with_stored_access_ever_loses_it_regardless_of_stripe_key(monkeypatch, stripe_key):
    monkeypatch.setattr(svc, "_STRIPE_API_KEY", stripe_key)
    losers = []
    paying = [("active", True, FUT), ("trialing", True, FUT), ("canceling", True, FUT)]
    for provider, (status, premium, exp), (sub_id, cust) in itertools.product(
        ["stripe", "google", "apple", "admin", None], paying, [("sub_1", "cus_1"), (None, "cus_1"), (None, None)]
    ):
        db = _DB(_matrix_user(provider, status, premium, exp, sub_id, cust))
        try:
            result = await svc.check_subscription_status(db, "u1")
        except Exception as exc:                      # the old code raised NameError here with a key set
            losers.append((provider, status, sub_id, cust, type(exc).__name__))
            continue
        if not result["is_premium"] or result["status"] != status:
            losers.append((provider, status, sub_id, cust, result["status"]))
        if any(w.get("is_premium") is False for w in db.users.writes):
            losers.append((provider, status, sub_id, cust, "revoked"))
    assert losers == []


@pytest.mark.parametrize("status,access,renew,product,expect_status,expect_plan,expect_pending", [
    ("active", True, "will_renew", "routecast_monthly", "active", "monthly", False),
    ("active", True, "will_renew", "routecast_annual", "active", "yearly", False),
    ("trialing", True, "will_renew", "routecast_monthly", "trialing", "monthly", False),
    ("active", True, "will_not_renew", "routecast_monthly", "canceling", "monthly", False),
    ("active", True, "will_change_product", "routecast_monthly", "active", "monthly", True),   # monthly -> annual at renewal
    ("in_billing_retry", False, "will_renew", "routecast_monthly", "past_due", "monthly", False),
    ("expired", False, None, "routecast_annual", "expired", "yearly", False),
])
def test_revenuecat_states_map_exactly_as_before_plus_the_additive_plan_change_flag(status, access, renew, product, expect_status, expect_plan, expect_pending):
    ms = 4_000_000_000_000
    snap = rc.evaluate([{
        "store": "app_store", "status": status, "gives_access": access, "auto_renewal_status": renew,
        "_store_product": product, "current_period_starts_at": ms, "current_period_ends_at": ms + 30 * 86400 * 1000,
        "starts_at": ms, "environment": "production", "entitlements": {"items": [{"lookup_key": "premium"}]},
    }])
    assert (snap["status"], snap["plan"], snap["plan_change_pending"]) == (expect_status, expect_plan, expect_pending)
    assert snap["is_premium"] is (expect_status in ("active", "trialing", "canceling"))


# ───────────────────────── backward compatibility ─────────────────────────

def _patch_signup(monkeypatch, db, fail_poll_write):
    async def none(*a, **k):
        return None

    async def create(db_, email, password, name, pending_plan="monthly"):
        return {"user_id": "u9", "email": email, "name": name, "created_at": PAST, "email_verified": False}

    async def update(db_, uid, data):
        if fail_poll_write:
            raise RuntimeError("mongo hiccup")
        return True

    monkeypatch.setattr(auth_router, "get_user_by_email", none)
    monkeypatch.setattr(auth_router, "create_user", create)
    monkeypatch.setattr(auth_router, "store_verification_token", none)
    monkeypatch.setattr(auth_router, "update_user", update)
    monkeypatch.setattr(auth_router, "send_signup_notification_email", lambda **k: True)
    monkeypatch.setattr(auth_router, "send_verification_email", lambda *a, **k: None)


@pytest.mark.asyncio
@pytest.mark.parametrize("fail_poll_write", [False, True])
async def test_signup_succeeds_identically_for_old_apps_even_if_the_poll_token_cannot_be_stored(monkeypatch, fail_poll_write):
    from fastapi import BackgroundTasks
    from models.user import UserCreate

    db = _DB()
    _patch_signup(monkeypatch, db, fail_poll_write)
    request = _request(db)
    data = UserCreate(email="new@example.com", password="Passw0rd!x", name="New")
    response = await auth_router.signup(data, BackgroundTasks(), request)
    body = json.loads(response.body)
    assert response.status_code == 201
    assert body["message"] == "Check your email to verify your account."       # the only field Android 251 / build 22 read
    assert ("verification_poll_token" in body) is (not fail_poll_write)         # additive and best-effort


@pytest.mark.asyncio
async def test_auth_me_is_a_strict_superset_of_the_fields_older_apps_read():
    old_fields = {"user_id", "email", "name", "email_verified", "created_at", "subscription_status", "subscription_plan",
                  "subscription_provider", "subscription_expiration", "is_premium", "entitlements", "trial_available",
                  "trial_days_remaining", "entitlement_state"}
    user = {"user_id": "u1", "email": "a@b.com", "name": "A", "email_verified": True, "created_at": PAST,
            "subscription_provider": "google", "subscription_status": "active", "is_premium": True,
            "subscription_plan": "monthly", "subscription_expiration": FUT, "google_purchase_token": "tok"}
    me = await auth_router.get_me(_request(_DB(user)), current_user={"sub": "u1"})
    fields = set(json.loads(me.model_dump_json()))
    assert old_fields <= fields
    assert fields - old_fields == {"subscription_auto_renew", "subscription_billing_issue", "subscription_plan_change_pending"}
    assert me.is_premium is True and me.subscription_status.value == "active"
    # provider-recorded flags are never reported for someone who has no access (no stale "auto-renew on")
    lapsed = {**user, "subscription_status": "expired", "is_premium": False, "subscription_expiration": PAST,
              "subscription_auto_renew": True}
    me2 = await auth_router.get_me(_request(_DB(lapsed)), current_user={"sub": "u1"})
    assert me2.subscription_auto_renew is None
