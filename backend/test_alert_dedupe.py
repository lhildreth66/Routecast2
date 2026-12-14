"""
Regression tests for item 62 (Dec 2026 Android testing round): duplicate weather alerts.

Root causes covered:
  1. An NWS feature with no usable id got a fresh random uuid4 on every fetch, so the same
     alert seen at several route sample points was never recognised as one alert.
  2. NWS can publish the same alert (same event/area/onset/expiry/sender) under more than one
     id (re-issued/updated products); id-only dedupe showed each copy as its own card.

Dedupe must never hide a *different* hazard: the same event in a different area, or with a
different expiry, stays a separate card.
"""
import asyncio
import os
from datetime import datetime, timedelta

import pytest
from httpx import ASGITransport, AsyncClient

import server
from providers import reload_providers
from server import WeatherAlert, app
from services.alert_dedupe import alert_content_key, stable_fallback_alert_id


def _props(**over):
    base = {
        "event": "Flood Watch",
        "areaDesc": "Wake; Durham",
        "onset": "2026-12-13T18:00:00-05:00",
        "expires": "2026-12-14T06:00:00-05:00",
        "senderName": "NWS Raleigh NC",
        "description": "Flooding possible near local rivers.",
    }
    base.update(over)
    return base


def test_content_key_ignores_id_case_and_whitespace():
    a = alert_content_key(_props())
    b = alert_content_key(_props(event="  flood watch ", areaDesc="WAKE;  DURHAM"))
    assert a == b


def test_content_key_distinguishes_different_hazards():
    base = alert_content_key(_props())
    assert alert_content_key(_props(areaDesc="Orange; Chatham")) != base
    assert alert_content_key(_props(expires="2026-12-14T09:00:00-05:00")) != base
    assert alert_content_key(_props(event="Flood Warning")) != base


def test_fallback_id_is_deterministic_not_random():
    p = _props()
    assert stable_fallback_alert_id(p) == stable_fallback_alert_id(dict(p))
    assert stable_fallback_alert_id(p) != stable_fallback_alert_id(_props(event="Flood Warning"))


def _alert(alert_id, **over):
    p = _props(**over)
    return WeatherAlert(
        id=alert_id,
        headline=p["event"],
        severity=over.get("severity", "Severe"),
        event=p["event"],
        description="desc",
        areas=p["areaDesc"],
        onset=p["onset"],
        expires=p["expires"],
        properties=p,
    )


def _run_alerts_endpoint(monkeypatch, per_waypoint_alerts):
    os.environ["ROUTECAST_MODE"] = "test"
    reload_providers("test")
    route_id = f"test-dedupe-{id(per_waypoint_alerts)}"
    now = datetime.utcnow()
    wps = [
        {
            "lat": 35.99 + i * 0.5,
            "lon": -78.9,
            "name": f"wp{i}",
            "distance_from_start": float(i * 30),
            "eta_minutes": i * 30,
            "arrival_time": (now + timedelta(minutes=30 * i)).isoformat(),
        }
        for i in range(len(per_waypoint_alerts))
    ]
    ctx = {
        "hazard_waypoints": wps,
        "departure_time": now.isoformat(),
        "total_distance_miles": 30.0 * len(wps),
        "total_duration_minutes": 30 * len(wps),
        "route_geometry": "",
        "origin": "A",
        "destination": "B",
    }

    # In-memory caches are disabled under pytest, so cache_route_context() stores nothing;
    # hand the endpoint its context directly.
    async def fake_ctx(_route_id):
        return ctx

    monkeypatch.setattr(server, "get_route_context_async", fake_ctx)
    calls = {"i": 0}

    async def fake_alerts(lat, lon):
        # The endpoint resamples the route into its own sample points, so cycle through the
        # supplied per-point lists in call order rather than indexing by position.
        result = per_waypoint_alerts[calls["i"] % len(per_waypoint_alerts)]
        calls["i"] += 1
        return result, "ok"

    async def fake_weather(lat, lon):
        return None

    monkeypatch.setattr(server, "get_noaa_alerts", fake_alerts)
    monkeypatch.setattr(server, "get_noaa_weather", fake_weather)

    async def _go():
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
            r = await client.get(f"/api/route/weather/alerts/{route_id}")
        assert r.status_code == 200
        return r.json()

    return asyncio.run(_go())


def test_endpoint_same_alert_with_two_ids_is_one_card(monkeypatch):
    dup_a = _alert("urn:oid:AAA.001")
    dup_b = _alert("urn:oid:AAA.002")  # same content, re-issued under a different id
    payload = _run_alerts_endpoint(monkeypatch, [[dup_a], [dup_b], [dup_a]])
    events = [c.get("event") for c in payload["alerts"]]
    assert events.count("Flood Watch") == 1, events


def test_endpoint_does_not_hide_a_different_area_or_expiry(monkeypatch):
    a = _alert("urn:oid:AAA.001")
    other_area = _alert("urn:oid:BBB.001", areaDesc="Orange; Chatham")
    other_expiry = _alert("urn:oid:CCC.001", expires="2026-12-14T09:00:00-05:00")
    payload = _run_alerts_endpoint(monkeypatch, [[a, other_area, other_expiry]])
    assert len(payload["alerts"]) == 3


def test_sparse_alerts_cannot_be_deduped_by_content():
    assert alert_content_key({"event": "Flood Watch"}) is None
    assert stable_fallback_alert_id({"event": "Flood Watch"}) != stable_fallback_alert_id({"event": "Flood Watch"})


@pytest.mark.parametrize("change", [
    {"description": "Different river at risk"},
    {"instruction": "Evacuate immediately"},
    {"severity": "Extreme"},
    {"geometry": {"type": "Point", "coordinates": [-79, 36]}},
    {"affectedZones": ["different-zone"]},
])
def test_warning_updates_keep_distinct_content_keys(change):
    assert alert_content_key(_props(**change)) != alert_content_key(_props())


def test_endpoint_distinct_description_retained(monkeypatch):
    a = _alert("urn:oid:AAA.001")
    b = _alert("urn:oid:BBB.001", description="A separate river is flooding")
    payload = _run_alerts_endpoint(monkeypatch, [[a, b]])
    assert len(payload["alerts"]) == 2


def test_endpoint_sparse_distinct_ids_retained(monkeypatch):
    a = _alert("urn:oid:AAA.001", senderName=None)
    b = _alert("urn:oid:BBB.001", senderName=None)
    payload = _run_alerts_endpoint(monkeypatch, [[a, b]])
    assert len(payload["alerts"]) == 2
