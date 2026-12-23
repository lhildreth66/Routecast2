"""Compare HERE car and tall-truck routes without changing RouteCast routing.

Run from the Render backend directory:
    python compare_here_bridge_routes.py

Makes TWO HERE API calls. Prints only distances, notices and route geometry
fingerprints (not the API key). A different route does not prove bridge safety.
"""
import asyncio
import hashlib
import json
import os
import httpx

ORIGIN = (35.9979, -78.9101)
DESTINATION = (36.0020, -78.9101)
URL = "https://router.hereapi.com/v8/routes"

async def request_route(client, mode, key):
    params = {
        "apikey": key,
        "transportMode": mode,
        "origin": f"{ORIGIN[0]},{ORIGIN[1]}",
        "destination": f"{DESTINATION[0]},{DESTINATION[1]}",
        "return": "summary,polyline,actions",
        "routingMode": "fast",
    }
    if mode == "truck":
        params["vehicle[height]"] = 411
    try:
        response = await client.get(URL, params=params)
    except httpx.HTTPError as exc:
        return {"mode": mode, "error": f"Network error: {type(exc).__name__}"}
    if response.status_code != 200:
        return {"mode": mode, "error": f"HERE HTTP {response.status_code}"}
    try:
        routes = response.json().get("routes", [])
    except ValueError:
        return {"mode": mode, "error": "Invalid JSON response"}
    if not routes:
        return {"mode": mode, "error": "No route returned"}
    sections = routes[0].get("sections", [])
    geometry = "|".join(section.get("polyline", "") for section in sections)
    return {
        "mode": mode,
        "height_cm": 411 if mode == "truck" else None,
        "distance_m": sum(s.get("summary", {}).get("length", 0) for s in sections),
        "duration_s": sum(s.get("summary", {}).get("duration", 0) for s in sections),
        "geometry_sha256": hashlib.sha256(geometry.encode()).hexdigest()[:16] if geometry else None,
        "notices": [n.get("code", "unknown") for s in sections for n in s.get("notices", [])],
    }

async def main():
    key = os.environ.get("HERE_API_KEY")
    if not key:
        print("ERROR: HERE_API_KEY is not configured")
        return
    async with httpx.AsyncClient(timeout=20) as client:
        car = await request_route(client, "car", key)
        truck = await request_route(client, "truck", key)
    print("CAR:", json.dumps(car))
    print("TRUCK_13FT6:", json.dumps(truck))
    if car.get("geometry_sha256") and truck.get("geometry_sha256"):
        print("SAME_ROUTE_GEOMETRY:", car["geometry_sha256"] == truck["geometry_sha256"])
    print("CAUTION: This comparison does not verify that the route avoids a known low bridge.")

if __name__ == "__main__":
    asyncio.run(main())
