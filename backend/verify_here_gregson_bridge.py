"""Diagnostic: compare HERE routes and whether they cross Durham's low bridge.

Run from Render backend shell:
    python verify_here_gregson_bridge.py

Makes two HERE API requests; does not change live RouteCast routing.
A positive result is a regression signal, not a guarantee of safe navigation.
"""
import asyncio
import json
import math
import os
import httpx

BRIDGE = (35.999087815137, -78.910133343453)
# Start south of the bridge and end north of it on South Gregson Street.
ORIGIN = (35.9979, -78.9101)
DESTINATION = (36.0020, -78.9101)
URL = "https://router.hereapi.com/v8/routes"

def decode_flexible_polyline(encoded):
    alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"
    values = []
    acc = shift = 0
    for char in encoded:
        value = alphabet.index(char)
        acc |= (value & 31) << shift
        if value & 32:
            shift += 5
        else:
            values.append(acc)
            acc = shift = 0
    if shift:
        raise ValueError("Incomplete HERE flexible polyline")
    def unsigned(v):
        return (v >> 1) ^ -(v & 1)
    index = 0
    version = values[index]; index += 1
    if version != 1:
        raise ValueError("Unsupported HERE flexible polyline version")
    header = values[index]; index += 1
    precision = header & 15
    third_dim = (header >> 4) & 7
    third_precision = (header >> 7) & 15
    factor = 10 ** precision
    coordinates = []
    lat = lon = third = 0
    stride = 3 if third_dim else 2
    while index + stride <= len(values):
        lat += unsigned(values[index]); lon += unsigned(values[index + 1]); index += 2
        if third_dim:
            third += unsigned(values[index]); index += 1
        coordinates.append((lat / factor, lon / factor))
    return coordinates

def distance_m(a, b):
    lat1, lon1 = map(math.radians, a)
    lat2, lon2 = map(math.radians, b)
    dlat = lat2 - lat1
    dlon = lon2 - lon1
    h = math.sin(dlat/2)**2 + math.cos(lat1)*math.cos(lat2)*math.sin(dlon/2)**2
    return 6371000 * 2 * math.asin(min(1, math.sqrt(h)))

def bridge_proximity_m(points):
    if not points:
        return None
    # Project to local meters; compute point-to-segment distance, not only vertices.
    latitude_scale = 111195
    longitude_scale = latitude_scale * math.cos(math.radians(BRIDGE[0]))
    xy = [((lon-BRIDGE[1])*longitude_scale,(lat-BRIDGE[0])*latitude_scale) for lat,lon in points]
    best = float("inf")
    for i, (x,y) in enumerate(xy):
        best = min(best, math.hypot(x,y))
        if i == 0:
            continue
        ax,ay = xy[i-1]
        dx,dy = x-ax,y-ay
        denom = dx*dx+dy*dy
        t = max(0,min(1,(-(ax*dx+ay*dy))/denom)) if denom else 0
        best = min(best, math.hypot(ax+t*dx,ay+t*dy))
    return round(best,1)

async def route(client, mode, height, key):
    params = {
        "apikey": key,
        "transportMode": mode,
        "origin": f"{ORIGIN[0]},{ORIGIN[1]}",
        "destination": f"{DESTINATION[0]},{DESTINATION[1]}",
        "return": "summary,polyline,actions",
        "routingMode": "fast",
    }
    if height:
        params["vehicle[height]"] = height
    try:
        resp = await client.get(URL, params=params)
        if resp.status_code != 200:
            return {"mode":mode,"error":f"HTTP {resp.status_code}"}
        routes = resp.json().get("routes", [])
        if not routes:
            return {"mode":mode,"error":"No route"}
        sections = routes[0].get("sections", [])
        points = []
        for section in sections:
            if section.get("polyline"):
                points.extend(decode_flexible_polyline(section["polyline"]))
        return {
            "mode":mode,"height_cm":height,
            "distance_m":sum(s.get("summary",{}).get("length",0) for s in sections),
            "closest_to_bridge_m":bridge_proximity_m(points),
            "notices":[{"code":n.get("code"),"severity":n.get("severity")} for s in sections for n in s.get("notices",[])],
            "geometry_points":len(points),
        }
    except (httpx.HTTPError,ValueError,IndexError) as exc:
        return {"mode":mode,"error":type(exc).__name__}

async def main():
    key = os.environ.get("HERE_API_KEY")
    if not key:
        print("ERROR: HERE_API_KEY missing")
        return
    async with httpx.AsyncClient(timeout=20) as client:
        car = await route(client,"car",None,key)
        truck = await route(client,"truck",411,key)
    print("CAR:",json.dumps(car))
    print("TRUCK_13FT6:",json.dumps(truck))
    print("INTERPRETATION: Near the bridge does not prove the road passes UNDER it.")
    print("If tall truck approaches the bridge, do not enable truck routing until map-segment verification.")

if __name__ == "__main__":
    asyncio.run(main())
