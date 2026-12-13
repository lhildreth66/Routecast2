"""
Regression tests for item #61/#68 (Dec 2026 Android testing round): the Bridge Height
Hazards tab showed a green "All Clear!" message any time bridge_clearance_alerts was
empty, even when Trucker Mode was enabled but the Overpass clearance check itself never
actually succeeded (outage/timeout/decode failure) -- an unchecked route was
indistinguishable from a confirmed-clear one. The backend computed bridge_check_succeeded
internally but never included it in the API response at all.

Also covers item #65: a realistic scenario matching the real, independently-confirmed
Gregson Street ("11-foot-8") railroad bridge in Durham, NC (OSM name "11-foot-8 Bridge",
real clearance 12'4" since the 2019 beam-raising -- confirmed via live Nominatim geocoding,
see register notes). Overpass itself is unreachable from this sandbox (IP-banned, see
register notes), so this uses a realistic MOCKED Overpass response matching that bridge's
real, publicly-documented attributes rather than a live call -- honestly disclosed as such,
not claimed as a live verification.
"""
import pytest
from httpx import ASGITransport, AsyncClient

import server
from providers import reload_providers


def _route_payload(**overrides):
    payload = {
        "origin": "47.6062,-122.3321",
        "destination": "45.5152,-122.6784",
        "vehicle_type": "car",
        "trucker_mode": True,
        "vehicle_height_ft": 13.0,
    }
    payload.update(overrides)
    return payload


def _patch_common(monkeypatch):
    monkeypatch.setattr(server, "ROUTECAST_MODE", "test")
    monkeypatch.setattr(server, "MAPBOX_ACCESS_TOKEN", "")
    monkeypatch.setattr(server, "SMART_REROUTE_ENABLED", False)
    reload_providers("test")

    async def fake_weather(lat, lon):
        return server.WeatherData(temperature=70, wind_speed="5 mph", conditions="Clear", humidity=40)

    async def fake_alerts(lat, lon):
        return [], "ok"

    monkeypatch.setattr(server, "get_noaa_weather", fake_weather)
    monkeypatch.setattr(server, "get_noaa_alerts", fake_alerts)


@pytest.mark.asyncio
async def test_bridge_check_succeeded_true_when_overpass_genuinely_confirms_zero_bridges(monkeypatch):
    _patch_common(monkeypatch)

    async def fake_bridge_check(route_geometry, vehicle_height_ft):
        return [], True  # genuinely checked, nothing found

    monkeypatch.setattr(server, "_get_bridge_clearances", fake_bridge_check)

    transport = ASGITransport(app=server.app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        response = await client.post("/api/route/weather", json=_route_payload())

    assert response.status_code == 200
    data = response.json()
    assert data["bridge_clearance_alerts"] == []
    assert data["bridge_alerts_enabled"] is True
    assert data["bridge_check_succeeded"] is True  # safe to say "All Clear"


@pytest.mark.asyncio
async def test_bridge_check_succeeded_false_when_overpass_fails_even_with_trucker_mode_on(monkeypatch):
    """REGRESSION for item 61: Trucker Mode ON + Overpass failure must NEVER look identical
    to a confirmed-clear result."""
    _patch_common(monkeypatch)

    async def fake_bridge_check(route_geometry, vehicle_height_ft):
        return [], False  # Overpass outage/timeout -- NOT a confirmed clear result

    monkeypatch.setattr(server, "_get_bridge_clearances", fake_bridge_check)

    transport = ASGITransport(app=server.app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        response = await client.post("/api/route/weather", json=_route_payload())

    assert response.status_code == 200
    data = response.json()
    assert data["bridge_clearance_alerts"] == []
    assert data["bridge_alerts_enabled"] is True
    assert data["bridge_check_succeeded"] is False  # must NOT be shown as "All Clear"


@pytest.mark.asyncio
async def test_bridge_alerts_enabled_false_when_trucker_mode_off(monkeypatch):
    """Without Trucker Mode (and no explicit bridge_height_alerts_enabled), the bridge check
    is never requested at all -- distinct from "requested but failed"."""
    _patch_common(monkeypatch)

    transport = ASGITransport(app=server.app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        response = await client.post(
            "/api/route/weather",
            json=_route_payload(trucker_mode=False, vehicle_height_ft=None),
        )

    assert response.status_code == 200
    data = response.json()
    assert data["bridge_alerts_enabled"] is False


@pytest.mark.asyncio
async def test_item65_gregson_street_style_low_clearance_bridge_is_detected_and_blocks_route(monkeypatch):
    """Realistic (mocked -- Overpass unreachable from this sandbox, see register notes)
    scenario matching the real Gregson Street / "11-foot-8" railroad bridge in Durham, NC:
    real-world clearance 12.33 ft (12'4"), vehicle height 13.5 ft -> must be flagged as a
    blocking conflict and force reroute_recommended."""
    _patch_common(monkeypatch)

    async def fake_bridge_check(route_geometry, vehicle_height_ft):
        margin = 12.33 - vehicle_height_ft
        return (
            [{
                "bridge_name": "Gregson St Railroad Bridge (\"11-foot-8\")",
                "clearance_ft": 12.33,
                "vehicle_height_ft": vehicle_height_ft,
                "margin_ft": margin,
                "distance_miles": 2.0,
                "latitude": 35.9990755,
                "longitude": -78.9101316,
                "warning": "Bridge clearance 12.33 ft is less than your vehicle height.",
            }],
            True,
        )

    monkeypatch.setattr(server, "_get_bridge_clearances", fake_bridge_check)

    transport = ASGITransport(app=server.app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        response = await client.post("/api/route/weather", json=_route_payload(vehicle_height_ft=13.5))

    assert response.status_code == 200
    data = response.json()
    assert data["bridge_check_succeeded"] is True
    assert len(data["bridge_clearance_alerts"]) == 1
    assert data["bridge_clearance_alerts"][0]["clearance_ft"] == 12.33
    assert data["reroute_recommended"] is True
    assert "Gregson" in data["reroute_reason"]
