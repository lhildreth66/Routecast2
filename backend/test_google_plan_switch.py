"""Google Play monthly -> annual switch: the backend contract the Android app relies on.

After Play replaces the monthly purchase in place, the app verifies the NEW purchase token. The
plan is derived from Google's base plan id, the stored token is replaced, and premium access is
never interrupted, including when Google verification is unavailable.
"""
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

import pytest
from fastapi import HTTPException

from models.user import GoogleReceiptVerifyRequest
from routers import subscription as sub
from services.subscription_service import _derive_google_plan


class _Users:
    def __init__(self, doc):
        self.doc = doc
        self.writes = []

    async def find_one(self, query):
        return dict(self.doc) if query.get("user_id") == self.doc["user_id"] else None

    async def update_one(self, query, update, *a, **k):
        self.writes.append(update["$set"])
        self.doc.update(update["$set"])


def _active_monthly(**over):
    doc = {
        "user_id": "u1", "subscription_provider": "google", "subscription_status": "active",
        "subscription_plan": "monthly", "is_premium": True, "google_purchase_token": "OLD-TOKEN",
        "subscription_expiration": datetime.now(timezone.utc) + timedelta(days=12),
        "trial_start": datetime.now(timezone.utc) - timedelta(days=40),
    }
    doc.update(over)
    return doc


def _call(doc, monkeypatch, google_result, token="NEW-TOKEN"):
    users = _Users(doc)
    request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(db=SimpleNamespace(users=users))))

    async def fake_verify(purchase_token, product_id, package_name):
        assert product_id == "routecast_vs1"  # the existing product: no new SKU is ever introduced
        assert purchase_token == token
        return google_result

    monkeypatch.setattr(sub, "verify_google_receipt", fake_verify)
    data = GoogleReceiptVerifyRequest(purchase_token=token, product_id="routecast_vs1", package_name="com.routecast.app")
    return users, sub.verify_google_purchase(data, request, current_user={"sub": "u1"})


def _google_valid(plan, expires_in_days=365):
    return {
        "valid": True, "verified_with_google": True, "subscription_status": "active", "plan": plan,
        "expiration": datetime.now(timezone.utc) + timedelta(days=expires_in_days), "message": "ok",
    }


def test_plan_is_derived_from_the_existing_base_plan_ids():
    def payload(base):
        return {"lineItems": [{"productId": "routecast_vs1", "autoRenewingPlan": {"basePlanId": base}}]}
    assert _derive_google_plan(payload("annual"), "routecast_vs1") == "yearly"
    assert _derive_google_plan(payload("monthly"), "routecast_vs1") == "monthly"


@pytest.mark.asyncio
async def test_verifying_the_new_token_flips_the_plan_to_yearly_and_keeps_premium(monkeypatch):
    doc = _active_monthly()
    users, call = _call(doc, monkeypatch, _google_valid("yearly"))
    response = await call
    assert response.valid is True
    assert doc["subscription_plan"] == "yearly"
    assert doc["google_purchase_token"] == "NEW-TOKEN"        # linked token replaced, ready for renewals
    assert doc["is_premium"] is True and doc["subscription_status"] == "active"
    assert doc["subscription_provider"] == "google"
    assert doc["subscription_expiration"] > datetime.now(timezone.utc) + timedelta(days=300)
    assert all(w.get("is_premium", True) is True for w in users.writes)  # never even briefly revoked


@pytest.mark.asyncio
async def test_google_unavailable_during_the_switch_leaves_the_monthly_entitlement_untouched(monkeypatch):
    doc = _active_monthly()
    before = dict(doc)
    users, call = _call(doc, monkeypatch, {"valid": False, "verified_with_google": False, "message": "Google API down"})
    with pytest.raises(HTTPException) as exc:
        await call
    assert exc.value.status_code == 502
    assert doc["is_premium"] is True
    assert doc["subscription_plan"] == before["subscription_plan"] == "monthly"
    assert doc["subscription_status"] == "active"
    assert doc["google_purchase_token"] == "OLD-TOKEN"        # nothing was overwritten on a failed verification
    assert doc["subscription_expiration"] == before["subscription_expiration"]


@pytest.mark.asyncio
async def test_inconclusive_google_answer_preserves_existing_state(monkeypatch):
    doc = _active_monthly()
    result = {"valid": False, "verified_with_google": True, "subscription_status": "inactive", "plan": "free", "expiration": None, "message": "not active"}
    users, call = _call(doc, monkeypatch, result)
    await call
    assert doc["is_premium"] is True
    assert doc["subscription_status"] == "active"
    assert doc["subscription_plan"] == "monthly"              # plan only changes on a confirmed entitlement


@pytest.mark.asyncio
async def test_an_active_subscriber_never_receives_the_optimistic_trial_overwrite(monkeypatch):
    doc = _active_monthly()
    users, call = _call(doc, monkeypatch, _google_valid("yearly"))
    await call
    assert not any(w.get("subscription_status") == "trialing" for w in users.writes)
