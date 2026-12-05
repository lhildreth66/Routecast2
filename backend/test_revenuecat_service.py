from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

import pytest
from fastapi import HTTPException
from pymongo.errors import DuplicateKeyError

from routers import subscription as subscription_router
from services import revenuecat_service as rc

NOW_MS = int(datetime.now(timezone.utc).timestamp() * 1000)
DAY = 24 * 3600 * 1000


def sub(**over):
    base = {
        "store": "app_store", "status": "active", "gives_access": True,
        "auto_renewal_status": "will_renew", "environment": "production",
        "starts_at": NOW_MS - 30 * DAY, "current_period_starts_at": NOW_MS - DAY,
        "current_period_ends_at": NOW_MS + 29 * DAY, "store_subscription_identifier": "2000001",
        "_store_product": "routecast_monthly", "product_id": "prod1",
    }
    base.update(over)
    return base


def test_evaluate_states():
    assert rc.evaluate([sub()])["status"] == "active"
    assert rc.evaluate([sub(status="trialing")])["status"] == "trialing"
    assert rc.evaluate([sub(auto_renewal_status="will_not_renew")])["status"] == "canceling"
    assert rc.evaluate([sub(status="in_billing_retry", gives_access=False)])["status"] == "past_due"
    expired = rc.evaluate([sub(status="expired", gives_access=False)])
    assert expired["status"] == "expired" and not expired["is_premium"]
    grace = rc.evaluate([sub(status="in_grace_period")])
    assert grace["is_premium"] and grace["billing_issue"]


def test_evaluate_plan_environment_and_filtering():
    annual = rc.evaluate([sub(_store_product="routecast_annual", environment="sandbox")])
    assert annual["plan"] == "yearly" and annual["environment"] == "sandbox"
    assert rc.evaluate([sub(store="play_store")]) is None
    assert rc.evaluate([sub(_store_product="other")]) is None
    wrong_ent = sub(entitlements={"items": [{"lookup_key": "other"}]})
    assert rc.evaluate([wrong_ent]) is None
    right_ent = sub(entitlements={"items": [{"lookup_key": "premium"}]}, _store_product=None)
    assert rc.evaluate([right_ent])["is_premium"]


def test_access_granting_subscription_wins():
    result = rc.evaluate([sub(status="expired", gives_access=False, current_period_ends_at=NOW_MS + 99 * DAY), sub()])
    assert result["status"] == "active"


def test_android_and_other_providers_are_protected():
    snapshot = rc.evaluate([sub()])
    google_user = {"subscription_provider": "google", "subscription_status": "active", "is_premium": True}
    assert rc.decide_write(google_user, snapshot)
    expired_google = {"subscription_provider": "google", "subscription_status": "expired", "is_premium": False}
    assert rc.decide_write(expired_google, rc.evaluate([sub(status="expired", gives_access=False)]))
    assert rc.decide_write(expired_google, snapshot) is None
    assert rc.decide_write({"subscription_status": "inactive"}, snapshot) is None


def test_transition_events():
    def snap(**o):
        return {**rc.evaluate([sub()]), **o}

    fresh = {"user_id": "u"}
    assert rc.transition_event(fresh, snap(status="trialing")) == "trial_started"
    apple_trial = {"subscription_provider": "apple", "subscription_status": "trialing"}
    assert rc.transition_event(apple_trial, snap()) == "trial_converted"
    assert rc.transition_event(apple_trial, snap(status="trialing")) is None
    apple_active = {"subscription_provider": "apple", "subscription_status": "active"}
    assert rc.transition_event(apple_active, snap(status="canceling")) == "canceled"
    assert rc.transition_event(apple_active, snap(status="expired", is_premium=False)) == "expired"
    assert rc.transition_event(apple_active, snap(billing_issue=True)) == "billing_issue"
    assert rc.transition_event({"subscription_provider": "google", "subscription_status": "active"}, snap()) == "subscribed"


class FakeCollection:
    def __init__(self, docs=None):
        self.docs = docs or []

    async def find_one(self, query, projection=None):
        return next((d for d in self.docs if all(d.get(k) == v for k, v in query.items())), None)

    async def update_one(self, query, update):
        doc = await self.find_one(query)
        doc.update(update["$set"])

    async def insert_one(self, doc):
        if "_id" in doc and any(d.get("_id") == doc["_id"] for d in self.docs):
            raise DuplicateKeyError("dup")
        self.docs.append(doc)

    async def delete_one(self, query):
        self.docs = [d for d in self.docs if d.get("_id") != query.get("_id")]


def make_db(user):
    return SimpleNamespace(users=FakeCollection([user]), subscription_logs=FakeCollection(),
                           subscription_notifications=FakeCollection())


@pytest.fixture
def configured(monkeypatch):
    monkeypatch.setenv("REVENUECAT_API_KEY", "sk_test")
    monkeypatch.setenv("REVENUECAT_PROJECT_ID", "projtest")
    sent = []
    monkeypatch.setattr(rc, "_send_notifications", lambda user, snapshot, event: sent.append(event))
    return sent


def patch_fetch(monkeypatch, subs):
    async def fake(app_user_id):
        return subs
    monkeypatch.setattr(rc, "fetch_apple_subscriptions", fake)


@pytest.mark.asyncio
async def test_sync_writes_apple_trial_and_notifies_once(monkeypatch, configured):
    user = {"user_id": "u1", "email": "a@b.com", "subscription_status": "inactive"}
    db = make_db(user)
    patch_fetch(monkeypatch, [sub(status="trialing", environment="sandbox")])
    result = await rc.sync_user(db, "u1", source="test")
    assert result["applied"]
    assert user["subscription_provider"] == "apple" and user["is_premium"] is True
    assert user["subscription_status"] == "trialing" and user["subscription_environment"] == "sandbox"
    assert user["trial_end"] == user["subscription_expiration"]
    assert configured == ["trial_started"]
    # Replays (duplicate webhook) neither change the event nor resend.
    await rc.sync_user(db, "u1", source="test")
    assert configured == ["trial_started"]


@pytest.mark.asyncio
async def test_sync_never_overwrites_google_entitlement(monkeypatch, configured):
    user = {"user_id": "u2", "subscription_provider": "google", "subscription_status": "active", "is_premium": True}
    patch_fetch(monkeypatch, [sub()])
    result = await rc.sync_user(make_db(user), "u2", source="test")
    assert not result["applied"] and user["subscription_provider"] == "google"
    assert configured == []


@pytest.mark.asyncio
async def test_missing_revenuecat_data_does_not_revoke(monkeypatch, configured):
    user = {"user_id": "u3", "subscription_provider": "apple", "subscription_status": "active", "is_premium": True}
    patch_fetch(monkeypatch, [])
    result = await rc.sync_user(make_db(user), "u3", source="test")
    assert not result["applied"] and user["is_premium"] is True

    async def boom(_):
        raise rc.RevenueCatUnavailable("down")
    monkeypatch.setattr(rc, "fetch_apple_subscriptions", boom)
    with pytest.raises(rc.RevenueCatUnavailable):
        await rc.sync_user(make_db(user), "u3", source="test")
    assert user["is_premium"] is True


@pytest.mark.asyncio
async def test_expiry_revokes_apple_user(monkeypatch, configured):
    user = {"user_id": "u4", "subscription_provider": "apple", "subscription_status": "active", "is_premium": True}
    patch_fetch(monkeypatch, [sub(status="expired", gives_access=False)])
    await rc.sync_user(make_db(user), "u4", source="test")
    assert user["is_premium"] is False and user["subscription_status"] == "expired" and user["subscription_plan"] == "free"
    assert configured == ["expired"]


# ---------------------------------------------------------------- plan switching

def monthly(**over):
    return sub(_store_product="routecast_monthly", store_subscription_identifier="2000001", **over)


def annual(**over):
    return sub(_store_product="routecast_annual", store_subscription_identifier="2000002",
               current_period_ends_at=NOW_MS + 365 * DAY, **over)


def test_scheduled_switch_is_not_reported_as_cancellation():
    # Apple keeps the monthly sub renewing until the switch; it must not read as "auto-renew off".
    snapshot = rc.evaluate([monthly(auto_renewal_status="will_change_product")])
    assert snapshot["status"] == "active" and snapshot["is_premium"] and snapshot["auto_renew"]
    assert snapshot["plan_change_pending"] is True and snapshot["plan"] == "monthly"
    assert rc.evaluate([monthly()])["plan_change_pending"] is False
    assert rc.evaluate([monthly(auto_renewal_status="will_not_renew")])["plan_change_pending"] is False


@pytest.mark.asyncio
async def test_immediate_upgrade_keeps_premium_and_switches_plan(monkeypatch, configured):
    user = {"user_id": "u5", "email": "a@b.com", "subscription_provider": "apple",
            "subscription_status": "active", "is_premium": True, "subscription_plan": "monthly"}
    db = make_db(user)
    # Apple ends the monthly sub and starts the annual one; RevenueCat lists both.
    old = monthly(status="expired", gives_access=False, current_period_ends_at=NOW_MS - 1000)
    patch_fetch(monkeypatch, [old, annual()])
    result = await rc.sync_user(db, "u5", source="test")
    assert result["applied"]
    assert user["is_premium"] is True and user["subscription_status"] == "active"
    assert user["subscription_plan"] == "yearly" and user["subscription_provider"] == "apple"
    assert user["apple_original_transaction_id"] == "2000002"
    # One user record, no churn emails: active -> active is silent.
    assert len(db.users.docs) == 1 and configured == []
    # A replayed webhook/sync changes nothing.
    await rc.sync_user(db, "u5", source="webhook:PRODUCT_CHANGE")
    assert user["subscription_plan"] == "yearly" and configured == []


@pytest.mark.asyncio
async def test_overlapping_subscriptions_resolve_to_one_entitlement(monkeypatch, configured):
    user = {"user_id": "u6", "subscription_provider": "apple", "subscription_status": "active", "is_premium": True}
    # Both report access at the same moment: the later period end wins deterministically.
    patch_fetch(monkeypatch, [monthly(), annual()])
    await rc.sync_user(make_db(user), "u6", source="test")
    assert user["subscription_plan"] == "yearly" and user["is_premium"] is True
    patch_fetch(monkeypatch, [annual(), monthly()])
    await rc.sync_user(make_db(user), "u6", source="test")
    assert user["subscription_plan"] == "yearly"


@pytest.mark.asyncio
async def test_scheduled_switch_keeps_monthly_access_until_renewal(monkeypatch, configured):
    user = {"user_id": "u7", "email": "a@b.com", "subscription_provider": "apple",
            "subscription_status": "active", "is_premium": True, "subscription_plan": "monthly"}
    patch_fetch(monkeypatch, [monthly(auto_renewal_status="will_change_product")])
    await rc.sync_user(make_db(user), "u7", source="test")
    assert user["is_premium"] is True and user["subscription_status"] == "active"
    assert user["subscription_auto_renew"] is True and user["subscription_plan_change_pending"] is True
    assert configured == []  # no "canceled" email for a plan change


@pytest.mark.asyncio
async def test_trialing_monthly_switch_keeps_access(monkeypatch, configured):
    user = {"user_id": "u8", "subscription_provider": "apple", "subscription_status": "trialing", "is_premium": True}
    patch_fetch(monkeypatch, [monthly(status="expired", gives_access=False), annual()])
    await rc.sync_user(make_db(user), "u8", source="test")
    assert user["is_premium"] is True and user["subscription_plan"] == "yearly"


@pytest.mark.asyncio
async def test_switch_never_touches_google_subscribers(monkeypatch, configured):
    user = {"user_id": "u9", "subscription_provider": "google", "subscription_status": "active",
            "is_premium": True, "subscription_plan": "monthly"}
    patch_fetch(monkeypatch, [annual()])
    result = await rc.sync_user(make_db(user), "u9", source="test")
    assert not result["applied"] and user["subscription_provider"] == "google" and user["subscription_plan"] == "monthly"


class FakeRequest:
    def __init__(self, db, headers, body):
        self.app = SimpleNamespace(state=SimpleNamespace(db=db))
        self.headers = headers
        self._body = body

    async def json(self):
        return self._body


@pytest.mark.asyncio
async def test_webhook_requires_secret_and_resyncs(monkeypatch, configured):
    monkeypatch.setenv("REVENUECAT_WEBHOOK_AUTH", "s3cret")
    user = {"user_id": "u5", "email": "a@b.com", "subscription_status": "inactive"}
    db = make_db(user)
    patch_fetch(monkeypatch, [sub()])
    body = {"event": {"type": "RENEWAL", "app_user_id": "$RCAnonymousID:x", "aliases": ["$RCAnonymousID:x", "u5"]}}

    with pytest.raises(HTTPException) as exc:
        await subscription_router.revenuecat_webhook(FakeRequest(db, {"authorization": "wrong"}, body))
    assert exc.value.status_code == 401
    monkeypatch.delenv("REVENUECAT_WEBHOOK_AUTH")
    with pytest.raises(HTTPException):
        await subscription_router.revenuecat_webhook(FakeRequest(db, {"authorization": ""}, body))
    monkeypatch.setenv("REVENUECAT_WEBHOOK_AUTH", "s3cret")

    out = await subscription_router.revenuecat_webhook(FakeRequest(db, {"authorization": "s3cret"}, body))
    assert out == {"received": True, "matched": True} and user["subscription_status"] == "active"
    unknown = await subscription_router.revenuecat_webhook(
        FakeRequest(db, {"authorization": "s3cret"}, {"event": {"app_user_id": "nobody"}}))
    assert unknown["matched"] is False


@pytest.mark.asyncio
async def test_status_refresh_is_throttled_and_apple_only(monkeypatch, configured):
    calls = []

    async def fake_sync(db, user_id, source, notify=True):
        calls.append(source)
        return {"applied": True}
    monkeypatch.setattr(rc, "sync_user", fake_sync)
    past = datetime.now(timezone.utc) - timedelta(days=1)
    lapsed = {"user_id": "u", "subscription_provider": "apple", "subscription_status": "active", "subscription_expiration": past}
    assert await rc.refresh_if_stale(None, lapsed) is True
    assert await rc.refresh_if_stale(None, {**lapsed, "revenuecat_synced_at": datetime.now(timezone.utc)}) is False
    assert await rc.refresh_if_stale(None, {**lapsed, "subscription_provider": "google"}) is False
    healthy = {**lapsed, "subscription_expiration": datetime.now(timezone.utc) + timedelta(days=5)}
    assert await rc.refresh_if_stale(None, healthy) is False
    assert len(calls) == 1


class FakeAuthedRequest(FakeRequest):
    pass


@pytest.mark.asyncio
async def test_legacy_apple_verify_never_trusts_unverified_receipts(monkeypatch, configured):
    user = {"user_id": "u6", "email": "a@b.com", "subscription_status": "inactive"}
    db = make_db(user)
    patch_fetch(monkeypatch, [sub()])
    data = SimpleNamespace(receipt_data="x.y.z", product_id="routecast_monthly")
    current = {"sub": "u6"}

    # With RevenueCat configured, the receipt is ignored and state comes from RevenueCat.
    out = await subscription_router.verify_apple_purchase(data, FakeAuthedRequest(db, {}, {}), current)
    assert out.valid is True and user["subscription_status"] == "active"

    # Without RevenueCat there is no fallback to the unverified-JWS path.
    monkeypatch.delenv("REVENUECAT_API_KEY")
    fresh = {"user_id": "u6", "subscription_status": "inactive"}
    with pytest.raises(HTTPException) as exc:
        await subscription_router.verify_apple_purchase(data, FakeAuthedRequest(make_db(fresh), {}, {}), current)
    assert exc.value.status_code == 503 and fresh["subscription_status"] == "inactive"
