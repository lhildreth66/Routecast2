"""Height-aware routing for trucks and RVs. HERE, Mapbox, weather and Overpass are stand-ins; nothing goes online."""
import httpx
import polyline
import pytest
from httpx import ASGITransport, AsyncClient

import server
from services import here_routing as here
from test_verify_here_low_bridges import encode

START, BRIDGE, SIDE, END = (35.99988, -78.90938), (35.99908, -78.91013), (35.99930, -78.91200), (35.99746, -78.91030)
HEIGHT_LIMIT = {"title": "Violated vehicle restriction.", "code": "violatedVehicleRestriction", "severity": "critical", "details": [{"type": "restriction", "maxHeight": 375}]}
TRIP = {"origin": "35.99988,-78.90938", "destination": "35.99746,-78.91030", "vehicle_type": "semi", "trucker_mode": True, "vehicle_height_ft": 13.5}


def section(points, notices=(), spans=(), metres=1609.344, **extra):
    return {"polyline": encode(points), "summary": {"length": metres, "duration": 120}, "notices": list(notices), "spans": list(spans),
            "actions": [{"action": "depart", "duration": 60, "length": 800, "instruction": "Head west on Peabody St.", "offset": 0},
                        {"action": "turn", "direction": "left", "duration": 60, "length": 809, "instruction": "Turn left onto Duke St.", "offset": 1}], **extra}


CLEAR = {"sections": [section([START, SIDE, END], spans=[{"offset": 0, "names": [{"value": "Peabody St", "language": "en"}]}, {"offset": 1, "names": [{"value": "Duke St", "language": "en"}]}])]}
BLOCKED = {"sections": [section([START, BRIDGE, END], [HEIGHT_LIMIT], [{"offset": 0}, {"offset": 1, "notices": [0]}])]}


@pytest.fixture
def world(monkeypatch):
    seen = {"here": [], "mapbox": 0, "overpass": 0, "answer": {"routes": [CLEAR]}, "status": 200, "bridges": ([], True)}

    def reply(request):
        seen["here"].append(request.url.params)
        return httpx.Response(seen["status"], json=seen["answer"])
    real = here.height_aware_route

    async def routed(*args, **kwargs):
        return await real(*args, transport=httpx.MockTransport(reply), **kwargs)

    async def mapbox(*_):
        seen["mapbox"] += 1
        return {"geometry": polyline.encode([START, BRIDGE, END], precision=6), "distance": 500, "duration": 60, "legs": [], "alternatives": []}

    async def overpass(*_):
        seen["overpass"] += 1
        return seen["bridges"]

    async def weather(*_):
        return server.WeatherData(temperature=70, wind_speed="5 mph", conditions="Clear", humidity=40)

    async def alerts(*_):
        return [], "ok"
    for name, value in {"get_mapbox_route": mapbox, "_get_bridge_clearances": overpass, "get_noaa_weather": weather, "get_noaa_alerts": alerts,
                        "ROUTECAST_MODE": "prod", "POLYLINE_PRECISION": 6, "MAPBOX_ACCESS_TOKEN": "", "SMART_REROUTE_ENABLED": False, "db": None}.items():
        monkeypatch.setattr(server, name, value)
    monkeypatch.setattr(here, "height_aware_route", routed)
    monkeypatch.setenv("HERE_API_KEY", "secret-key")
    monkeypatch.setenv("HERE_ROUTING_ENABLED", "1")
    server._route_cache.clear()
    return seen


async def ask(**changes):
    async with AsyncClient(transport=ASGITransport(app=server.app), base_url="http://test") as client:
        response = await client.post("/api/route/weather", json={**TRIP, **changes})
    assert response.status_code == 200, response.text
    assert "secret-key" not in response.text
    return response.json()


@pytest.mark.asyncio
async def test_a_truck_gets_one_height_aware_route_for_map_directions_and_weather(world):
    data = await ask()
    sent = world["here"][0]
    assert (sent["transportMode"], sent["vehicle[height]"], world["mapbox"], world["overpass"]) == ("truck", "412", 0, 0)
    assert polyline.decode(data["route_geometry"], 6) == [START, SIDE, END]
    assert [s["instruction"] for s in data["turn_by_turn"]] == ["Head west on Peabody St.", "Turn left onto Duke St."]
    assert [s["road_name"] for s in data["turn_by_turn"]] == ["Peabody St", "Duke St"]
    assert (data["total_distance_miles"], data["total_duration_minutes"], data["routing_provider"]) == (1.0, 2, "here")
    assert (data["clearance_status"], data["bridge_alerts_enabled"], data["bridge_check_succeeded"], data["bridge_clearance_alerts"]) == ("no_known_restriction", True, True, [])
    assert {(w["waypoint"]["lat"], w["waypoint"]["lon"]) for w in data["waypoints"]} >= {START}
    assert "Google Maps" in data["trucker_warnings"][0]


@pytest.mark.asyncio
async def test_a_13_6_vehicle_is_warned_about_a_12_4_limit_here_could_not_avoid(world):
    world["answer"] = {"routes": [BLOCKED]}
    data = await ask()
    [limit] = data["bridge_clearance_alerts"]
    assert (limit["clearance_ft"], limit["margin_ft"], limit["warning_level"], (limit["latitude"], limit["longitude"])) == (12.3, -1.2, "danger", BRIDGE)
    assert limit["warning"] == "DANGER: 12 ft 3 in limit. Your vehicle is 13 ft 6 in. Do not take this route."
    assert data["clearance_status"] == "restriction_detected" and data["reroute_recommended"] is True


@pytest.mark.asyncio
async def test_a_route_with_no_known_limit_beats_a_blocked_one_and_blocked_ones_are_never_offered(world, monkeypatch):
    monkeypatch.setattr(server, "SMART_REROUTE_ENABLED", True)
    world["answer"] = {"routes": [BLOCKED, CLEAR, BLOCKED]}
    data = await ask()
    assert world["here"][0]["alternatives"] == "2"
    assert data["clearance_status"] == "no_known_restriction" and data["route_alternatives"] == [] and world["overpass"] == 0


@pytest.mark.asyncio
async def test_when_here_fails_the_driver_is_told_clearance_is_not_verified(world):
    for status, answer in ((500, {}), (429, {}), (401, {}), (200, {"routes": []}), (200, {"routes": [{"sections": [{}]}]}), (200, [])):
        world.update(status=status, answer=answer)
        server._route_cache.clear()
        data = await ask()
        assert (data["routing_provider"], data["clearance_status"], data["bridge_check_succeeded"]) == ("mapbox", "unverified", False)
        assert data["trucker_warnings"][0].startswith("Bridge clearance not verified")
    world["bridges"] = ([{"bridge_name": "Gregson", "clearance_ft": 12.3, "vehicle_height_ft": 13.5, "margin_ft": -1.2, "warning_level": "danger", "distance_miles": 0.1, "warning": "x"}], True)
    assert (await ask())["clearance_status"] == "restriction_detected"


@pytest.mark.asyncio
async def test_cars_and_a_switched_off_flag_never_reach_here(world, monkeypatch):
    data = await ask(vehicle_type="car", trucker_mode=False, vehicle_height_ft=None)
    assert (data["routing_provider"], data["clearance_status"], data["bridge_alerts_enabled"], world["mapbox"]) == ("mapbox", "not_checked", False, 1)
    monkeypatch.setenv("HERE_ROUTING_ENABLED", "0")
    data = await ask()
    # The two fields the Android app waits for arrive even with HERE switched off.
    assert (data["routing_provider"], data["bridge_alerts_enabled"], data["bridge_check_succeeded"], world["here"]) == ("mapbox", True, True, [])


@pytest.mark.asyncio
async def test_what_here_is_asked_for(world):
    async def params(**kw):
        server._route_cache.clear()
        await ask(**kw)
        return world["here"][-1]
    assert {t: (await params(vehicle_type=t))["transportMode"] for t in ("car", "suv", "semi", "rv", "trailer", "truck")} == {"car": "truck", "suv": "truck", "semi": "truck", "rv": "car", "trailer": "car", "truck": "car"}
    toggle = await params(vehicle_type="car", trucker_mode=False, bridge_height_alerts_enabled=True, vehicle_height_ft=9)
    assert (toggle["transportMode"], toggle["vehicle[height]"]) == ("car", "275")
    sent = await params(vehicle_height_ft=None, vehicle_weight_lbs=80000, vehicle_length_ft=70, avoid_tolls=True, avoid_highways=True, waypoints=[{"lat": 35.9, "lng": -78.9}, {"lat": 35.8, "lng": -78.8}])
    assert (sent["vehicle[height]"], sent["vehicle[grossWeight]"], sent["vehicle[length]"], sent["avoid[features]"]) == ("412", "36288", "2134", "controlledAccessHighway,tollRoad")
    assert sent.get_list("via") == ["35.900000,-78.900000", "35.800000,-78.800000"]


def test_stops_join_into_one_line_and_limits_keep_their_place_along_the_whole_trip():
    far = (36.10, -78.91)
    route = here._convert({"sections": [section([far, START], metres=16093.44), section([START, BRIDGE, END], [HEIGHT_LIMIT], [{"offset": 1, "notices": [0]}])]}, 13.5)
    assert polyline.decode(route["geometry"], 6) == [far, START, BRIDGE, END] and len(route["legs"]) == 2
    assert route["restrictions"][0]["distance_miles"] == 10.1
    weight = {"title": "Violated vehicle restriction.", "code": "violatedVehicleRestriction", "severity": "critical", "details": [{"maxGrossWeight": 5000}]}
    other = here._convert({"sections": [section([START, END], [weight, {"code": "x", "severity": "info"}])]}, 13.5)
    assert (other["restrictions"], other["other_restrictions"]) == ([], ["Violated vehicle restriction."])


def test_a_limit_an_inch_too_low_still_reads_as_a_conflict():
    notice = {**HEIGHT_LIMIT, "details": [{"maxHeight": 411}]}
    [limit] = here._convert({"sections": [section([START, BRIDGE, END], [notice], [{"offset": 1, "notices": [0]}])]}, 13.5)["restrictions"]
    assert limit["margin_ft"] < 0
