"""Verify the email on ANOTHER device (laptop browser) and the iPhone's poll flips to verified.

Drives the real endpoints, `GET /auth/verify-email` (what the emailed link opens) and
`GET /auth/verification-status` (what the iPhone polls with its signup poll token), against an
in-memory database, so the cross-device contract is covered end to end rather than field by field.
"""
import json
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

import pytest
from fastapi import BackgroundTasks

from routers import auth as auth_router


def _match(doc, query):
    for key, cond in query.items():
        value = doc.get(key)
        if isinstance(cond, dict):
            if "$gt" in cond and not (value is not None and value > cond["$gt"]):
                return False
        elif value != cond:
            return False
    return True


class _Collection:
    def __init__(self, docs):
        self.docs = docs

    async def find_one(self, query, projection=None):
        return next((d for d in self.docs if _match(d, query)), None)

    async def update_one(self, query, update, *a, **k):
        doc = next((d for d in self.docs if _match(d, query)), None)
        if doc is not None:
            doc.update(update.get("$set", {}))
        return SimpleNamespace(modified_count=1 if doc is not None else 0, matched_count=1 if doc is not None else 0)


def _world(email_verified=False):
    now = datetime.now(timezone.utc)
    users = [{
        "user_id": "u1", "email": "driver@example.com", "email_verified": email_verified,
        "verification_poll_token": "u1.pollsecret", "verification_poll_expires": now + timedelta(hours=24),
    }, {
        "user_id": "u2", "email": "other@example.com", "email_verified": False,
        "verification_poll_token": "u2.othersecret", "verification_poll_expires": now + timedelta(hours=24),
    }]
    tokens = [{
        "_id": 1, "token": "emailed-link-token-123456", "token_type": "email_verification", "used": False,
        "expires_at": now + timedelta(hours=24), "user_id": "u1",
    }]
    db = SimpleNamespace(users=_Collection(users), verification_tokens=_Collection(tokens))
    request = SimpleNamespace(
        app=SimpleNamespace(state=SimpleNamespace(db=db)),
        url=SimpleNamespace(path="/api/auth/verify-email"),
        query_params={"token": "emailed-link-token-123456"},
    )
    return db, request


async def _iphone_poll(request, poll):
    response = await auth_router.verification_status(request, poll=poll)
    return json.loads(response.body)["verified"]


async def _click_link_on_other_device(request, token="emailed-link-token-123456"):
    return await auth_router._verify_email_with_token(token, BackgroundTasks(), request, wants_json=True)


@pytest.mark.asyncio
async def test_iphone_poll_flips_to_verified_after_the_link_is_opened_on_another_device():
    db, request = _world()
    assert await _iphone_poll(request, "u1.pollsecret") is False          # waiting on the iPhone

    response = await _click_link_on_other_device(request)                  # customer clicks the link on a laptop
    assert response.status_code == 200
    assert json.loads(response.body)["email"] == "driver@example.com"

    assert await _iphone_poll(request, "u1.pollsecret") is True            # iPhone notices on its next check
    assert db.verification_tokens.docs[0]["used"] is True


@pytest.mark.asyncio
async def test_other_customers_and_wrong_tokens_never_see_the_verification():
    db, request = _world()
    await _click_link_on_other_device(request)
    assert await _iphone_poll(request, "u2.othersecret") is False          # a different account is unaffected
    assert await _iphone_poll(request, "u1.wrongsecret") is False          # right account, wrong secret
    assert await _iphone_poll(request, "u1") is False                      # malformed
    assert await _iphone_poll(request, "") is False


@pytest.mark.asyncio
async def test_clicking_the_link_twice_still_leaves_the_account_verified():
    db, request = _world()
    await _click_link_on_other_device(request)
    again = await _click_link_on_other_device(request)                     # e.g. link re-opened on the phone itself
    assert again.status_code == 200
    assert await _iphone_poll(request, "u1.pollsecret") is True


@pytest.mark.asyncio
async def test_an_invalid_or_expired_link_does_not_verify_anything():
    db, request = _world()
    bad = await _click_link_on_other_device(request, token="not-a-real-token-123456")
    assert bad.status_code == 400
    db.verification_tokens.docs[0]["expires_at"] = datetime.now(timezone.utc) - timedelta(minutes=1)
    expired = await _click_link_on_other_device(request)
    assert expired.status_code == 400
    assert await _iphone_poll(request, "u1.pollsecret") is False


@pytest.mark.asyncio
async def test_poll_token_expires_after_24_hours_even_if_verified():
    db, request = _world(email_verified=True)
    db.users.docs[0]["verification_poll_expires"] = datetime.now(timezone.utc) - timedelta(seconds=1)
    assert await _iphone_poll(request, "u1.pollsecret") is False
