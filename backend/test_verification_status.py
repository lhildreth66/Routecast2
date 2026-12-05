"""The signup screen polls /auth/verification-status to detect a completed email verification."""
import json
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

import pytest

from routers import auth as auth_router


class _Users:
    def __init__(self, docs):
        self.docs = docs

    async def find_one(self, query):
        return next((d for d in self.docs if all(d.get(k) == v for k, v in query.items())), None)


def _request(*users):
    db = SimpleNamespace(users=_Users(list(users)))
    return SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(db=db)))


def _user(verified, expires_in=timedelta(hours=1), token="u1.secret"):
    return {
        "user_id": "u1", "email": "a@b.com", "email_verified": verified,
        "verification_poll_token": token,
        "verification_poll_expires": datetime.now(timezone.utc) + expires_in,
    }


async def _status(request, poll):
    response = await auth_router.verification_status(request, poll=poll)
    assert response.headers["cache-control"] == "no-store"
    return json.loads(response.body)["verified"]


def test_poll_token_is_prefixed_with_user_id_and_unique():
    a, b = auth_router._new_poll_token("u1"), auth_router._new_poll_token("u1")
    assert a.startswith("u1.") and a != b and len(a.split(".", 1)[1]) >= 24


@pytest.mark.asyncio
async def test_reports_verified_only_for_the_matching_unexpired_token():
    assert await _status(_request(_user(True)), "u1.secret") is True
    assert await _status(_request(_user(False)), "u1.secret") is False


@pytest.mark.asyncio
async def test_wrong_secret_expired_unknown_and_malformed_all_look_unverified():
    request = _request(_user(True))
    assert await _status(request, "u1.wrong") is False
    assert await _status(request, "u2.secret") is False      # unknown user
    assert await _status(request, "secret") is False         # no user id part
    assert await _status(request, "") is False
    assert await _status(request, "u1.") is False
    assert await _status(_request(_user(True, expires_in=timedelta(seconds=-5))), "u1.secret") is False


@pytest.mark.asyncio
async def test_user_without_a_poll_token_is_never_reported():
    legacy = {"user_id": "u1", "email_verified": True}
    assert await _status(_request(legacy), "u1.secret") is False


@pytest.mark.asyncio
async def test_naive_expiry_datetimes_are_treated_as_utc():
    user = _user(True)
    user["verification_poll_expires"] = datetime.utcnow() + timedelta(hours=1)
    assert await _status(_request(user), "u1.secret") is True
