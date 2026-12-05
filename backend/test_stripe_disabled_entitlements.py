"""Legacy Stripe customers must keep their stored entitlement even if STRIPE_API_KEY is set.

`import stripe` is disabled in services/subscription_service.py, so before the explicit
_STRIPE_LIVE_CHECKS_ENABLED switch these branches raised NameError (500) or revoked premium
without ever asking Stripe.
"""
from datetime import datetime, timedelta, timezone

import pytest
from fastapi import HTTPException

from services import subscription_service as svc
from routers import subscription as subscription_router


class _Users:
    def __init__(self, doc):
        self.doc = doc
        self.updates = []

    async def find_one(self, query):
        return self.doc if query.get("user_id") == self.doc["user_id"] else None

    async def update_one(self, query, update, *a, **k):
        self.updates.append((query, update))


class _DB:
    def __init__(self, doc):
        self.users = _Users(doc)


def _stripe_user(**over):
    doc = {
        "user_id": "u1",
        "subscription_provider": "stripe",
        "subscription_status": "active",
        "subscription_plan": "yearly",
        "subscription_expiration": datetime.now(timezone.utc) + timedelta(days=200),
        "is_premium": True,
    }
    doc.update(over)
    return doc


@pytest.mark.asyncio
@pytest.mark.parametrize("extra", [
    {"stripe_subscription_id": "sub_123", "stripe_customer_id": "cus_1"},   # live-check branch
    {"stripe_customer_id": "cus_1"},                                          # rediscovery guard branch
    {},                                                                      # "no customer id" guard that used to revoke
])
async def test_legacy_stripe_premium_is_preserved_even_with_stripe_key_set(monkeypatch, extra):
    monkeypatch.setattr(svc, "_STRIPE_API_KEY", "sk_test_configured")
    db = _DB(_stripe_user(**extra))

    result = await svc.check_subscription_status(db, "u1")

    assert result["is_premium"] is True
    assert result["status"] == "active"
    assert result["plan"] == "yearly"
    assert db.users.updates == [], "no write (revocation or re-link) may happen from a disabled Stripe path"


def test_stripe_live_checks_are_explicitly_disabled():
    assert svc._STRIPE_LIVE_CHECKS_ENABLED is False


@pytest.mark.asyncio
async def test_unused_stripe_endpoints_fail_cleanly_not_with_a_nameerror_500():
    for call in (
        subscription_router.create_checkout_session(data=None, request=None, current_user={}),
        subscription_router.create_customer_portal_session(request=None, current_user={}),
    ):
        with pytest.raises(HTTPException) as exc:
            await call
        assert exc.value.status_code == 410
        assert "App Store or Google Play" in exc.value.detail
