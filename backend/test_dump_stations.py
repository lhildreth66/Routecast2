"""
Regression test for the Dump Station Finder HTTP 500 defect (item #11/12, Dec 2026
Android testing round).

Root cause: search_dump_stations()'s outer exception handler only caught
`except httpx.HTTPError`. When every Overpass mirror failed for a reason that
ISN'T an httpx.HTTPError -- e.g. a mirror returning an HTML error page instead of
JSON, which raises a plain json.JSONDecodeError from response.json() -- the
resulting `raise last_error` was NEVER caught by the outer handler and propagated
as an unhandled 500, regardless of search radius. Confirmed live during this
investigation: overpass.kumi.systems is currently returning an HTML error page
(not JSON) from this sandbox, which is exactly this failure mode.
"""
import pytest
from httpx import AsyncClient, ASGITransport

import server


class _HtmlErrorResponse:
    """Simulates a real Overpass mirror returning an HTML error page with HTTP 200 --
    raise_for_status() does nothing, but .json() raises a JSONDecodeError, which is NOT
    an httpx.HTTPError subclass."""
    status_code = 200

    def raise_for_status(self):
        return None

    def json(self):
        import json
        return json.loads("<html>not json</html>")


class _AllMirrorsReturnHtmlClient:
    def __init__(self, *args, **kwargs):
        pass

    async def __aenter__(self):
        return self

    async def __aexit__(self, *a):
        return False

    async def post(self, *a, **k):
        return _HtmlErrorResponse()


class _WorkingResponse:
    status_code = 200

    def raise_for_status(self):
        return None

    def json(self):
        return {
            "elements": [
                {"type": "node", "tags": {"name": "Test Dump Station"}, "lat": 36.0, "lon": -78.9}
            ]
        }


class _FirstMirrorHtmlSecondWorksClient:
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
            return _HtmlErrorResponse()
        return _WorkingResponse()


@pytest.mark.asyncio
async def test_dump_stations_does_not_500_when_overpass_returns_non_json_error(monkeypatch):
    monkeypatch.setattr("server.httpx.AsyncClient", _AllMirrorsReturnHtmlClient)
    transport = ASGITransport(app=server.app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        resp = await client.post(
            "/api/dump-stations/search",
            json={"latitude": 36.0, "longitude": -78.9, "radius_miles": 25, "subscription_id": "sub_test"},
        )
    assert resp.status_code == 503, resp.text
    assert "unavailable" in resp.json()["detail"].lower()


@pytest.mark.asyncio
async def test_dump_stations_does_not_500_at_100_miles_either(monkeypatch):
    monkeypatch.setattr("server.httpx.AsyncClient", _AllMirrorsReturnHtmlClient)
    transport = ASGITransport(app=server.app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        resp = await client.post(
            "/api/dump-stations/search",
            json={"latitude": 36.0, "longitude": -78.9, "radius_miles": 100, "subscription_id": "sub_test"},
        )
    assert resp.status_code == 503, resp.text


@pytest.mark.asyncio
async def test_dump_stations_falls_back_to_next_mirror_on_bad_response(monkeypatch):
    _FirstMirrorHtmlSecondWorksClient.call_count = 0
    monkeypatch.setattr("server.httpx.AsyncClient", _FirstMirrorHtmlSecondWorksClient)
    transport = ASGITransport(app=server.app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        resp = await client.post(
            "/api/dump-stations/search",
            json={"latitude": 36.0, "longitude": -78.9, "radius_miles": 25, "subscription_id": "sub_test"},
        )
    assert resp.status_code == 200, resp.text
    assert resp.json()["stations"][0]["name"] == "Test Dump Station"
    assert _FirstMirrorHtmlSecondWorksClient.call_count >= 2
