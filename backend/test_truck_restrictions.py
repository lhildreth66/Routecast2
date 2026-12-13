"""
Regression test for the Truck Restrictions HTTP 500 defect (item #57/58, Dec 2026
Android testing round).

Root cause: search_truck_restrictions() referenced TRUCK_RESTRICTIONS in
require_premium(request.subscription_id, TRUCK_RESTRICTIONS) but that name was
NEVER DEFINED anywhere (common/features.py had no such constant, and server.py's
import line never imported it) -- a guaranteed NameError on every single call,
raised BEFORE the function's own try/except block, so FastAPI turned it into an
unhandled 500 regardless of radius, subscription_id, or any other input.
"""
import pytest
from httpx import AsyncClient, ASGITransport

import server


class _FakeOverpassResponse:
    status_code = 200

    def raise_for_status(self):
        return None

    def json(self):
        return {
            "elements": [
                {
                    "type": "way",
                    "tags": {"name": "Test Rd", "maxheight": "12.4"},
                    "center": {"lat": 36.0, "lon": -78.9},
                }
            ]
        }


class _FakeOverpassClient:
    def __init__(self, *args, **kwargs):
        pass

    async def __aenter__(self):
        return self

    async def __aexit__(self, *a):
        return False

    async def post(self, *a, **k):
        return _FakeOverpassResponse()


@pytest.mark.asyncio
async def test_truck_restrictions_no_longer_500s_at_25_miles(monkeypatch):
    monkeypatch.setattr("server.httpx.AsyncClient", _FakeOverpassClient)
    transport = ASGITransport(app=server.app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        resp = await client.post(
            "/api/truck-restrictions/search",
            json={"latitude": 36.0, "longitude": -78.9, "radius_miles": 25, "subscription_id": "sub_test"},
        )
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["restrictions"][0]["type"] == "height"


@pytest.mark.asyncio
async def test_truck_restrictions_no_longer_500s_at_100_miles(monkeypatch):
    monkeypatch.setattr("server.httpx.AsyncClient", _FakeOverpassClient)
    transport = ASGITransport(app=server.app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        resp = await client.post(
            "/api/truck-restrictions/search",
            json={"latitude": 36.0, "longitude": -78.9, "radius_miles": 100, "subscription_id": "sub_test"},
        )
    assert resp.status_code == 200, resp.text


@pytest.mark.asyncio
async def test_truck_restrictions_without_subscription_gets_premium_locked_not_500(monkeypatch):
    """Without entitlement this must be a clean 403 premium-locked response, never a 500."""
    monkeypatch.setattr("server.httpx.AsyncClient", _FakeOverpassClient)
    transport = ASGITransport(app=server.app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        resp = await client.post(
            "/api/truck-restrictions/search",
            json={"latitude": 36.0, "longitude": -78.9, "radius_miles": 25},
        )
    assert resp.status_code == 403


def test_truck_restrictions_feature_constant_is_registered():
    from common.features import TRUCK_RESTRICTIONS, is_premium_feature
    assert is_premium_feature(TRUCK_RESTRICTIONS)


class _AllMirrorsFailClient:
    def __init__(self, *args, **kwargs):
        pass

    async def __aenter__(self):
        return self

    async def __aexit__(self, *a):
        return False

    async def post(self, *a, **k):
        raise Exception("mirror down")


class _FirstMirrorFailsSecondSucceedsClient:
    """Simulates the primary Overpass mirror being down while a backup mirror answers --
    proves the fallback actually tries every URL in OVERPASS_URLS, not just the first."""
    call_count = 0

    def __init__(self, *args, **kwargs):
        pass

    async def __aenter__(self):
        return self

    async def __aexit__(self, *a):
        return False

    async def post(self, url, *a, **k):
        type(self).call_count += 1
        if type(self).call_count == 1:
            raise Exception("primary mirror down")
        return _FakeOverpassResponse()


@pytest.mark.asyncio
async def test_truck_restrictions_falls_back_to_next_overpass_mirror(monkeypatch):
    _FirstMirrorFailsSecondSucceedsClient.call_count = 0
    monkeypatch.setattr("server.httpx.AsyncClient", _FirstMirrorFailsSecondSucceedsClient)
    transport = ASGITransport(app=server.app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        resp = await client.post(
            "/api/truck-restrictions/search",
            json={"latitude": 36.0, "longitude": -78.9, "radius_miles": 25, "subscription_id": "sub_test"},
        )
    assert resp.status_code == 200, resp.text
    assert resp.json()["restrictions"][0]["type"] == "height"
    assert _FirstMirrorFailsSecondSucceedsClient.call_count >= 2


@pytest.mark.asyncio
async def test_truck_restrictions_all_mirrors_down_returns_honest_message_not_empty_success(monkeypatch):
    """When every Overpass mirror fails, the response must carry a clear failure message --
    an empty restrictions list with NO message would look identical to a confirmed-clear area."""
    monkeypatch.setattr("server.httpx.AsyncClient", _AllMirrorsFailClient)
    transport = ASGITransport(app=server.app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        resp = await client.post(
            "/api/truck-restrictions/search",
            json={"latitude": 36.0, "longitude": -78.9, "radius_miles": 25, "subscription_id": "sub_test"},
        )
    assert resp.status_code == 200
    body = resp.json()
    assert body["restrictions"] == []
    assert body["message"]
    assert "unavailable" in body["message"].lower()
