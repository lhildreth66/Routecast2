"""Opt-in HERE Routing v8 truck route probe. Not wired to production route selection."""
import math
import os
import httpx

HERE_ROUTING_URL = "https://router.hereapi.com/v8/routes"

class HereRoutingError(RuntimeError):
    pass

async def calculate_truck_route(origin, destination, vehicle_height_ft=13.5, *, api_key=None, transport=None):
    """Return sanitized route diagnostics; never expose the HERE API key."""
    key = api_key or os.environ.get("HERE_API_KEY")
    if not key:
        raise HereRoutingError("HERE_API_KEY is not configured")
    if not (5 <= vehicle_height_ft <= 20):
        raise ValueError("Vehicle height must be between 5 and 20 feet")
    # Rounded up, so a vehicle is never sent as shorter than it is (13 ft 6 in is 411.48 cm).
    height_cm = math.ceil(round(vehicle_height_ft * 30.48, 4))
    params = {
        "apikey": key,
        "transportMode": "truck",
        "origin": f"{origin[0]:.6f},{origin[1]:.6f}",
        "destination": f"{destination[0]:.6f},{destination[1]:.6f}",
        "return": "summary,polyline,actions,instructions",
        "vehicle[height]": height_cm,
        "routingMode": "fast",
    }
    async with httpx.AsyncClient(timeout=15, transport=transport) as client:
        try:
            response = await client.get(HERE_ROUTING_URL, params=params)
        except httpx.HTTPError as exc:
            raise HereRoutingError(f"HERE network error: {type(exc).__name__}") from exc
    if response.status_code != 200:
        raise HereRoutingError(f"HERE HTTP {response.status_code}: truck routing unavailable or request rejected")
    data = response.json()
    routes = data.get("routes") or []
    if not routes:
        raise HereRoutingError("HERE returned no truck-compatible route")
    result = []
    for route in routes[:3]:
        sections = route.get("sections") or []
        result.append({
            "distance_m": sum(s.get("summary", {}).get("length", 0) for s in sections),
            "duration_s": sum(s.get("summary", {}).get("duration", 0) for s in sections),
            "section_count": len(sections),
            "notices": [n for s in sections for n in s.get("notices", [])],
            "polyline_present": all(bool(s.get("polyline")) for s in sections),
        })
    return {"provider": "HERE", "mode": "truck", "height_cm": height_cm, "routes": result}
