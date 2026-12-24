"""Does HERE steer a tall vehicle away from a real low bridge?

Standalone and read-only. Makes 9 HERE requests (6 car, 3 truck) and changes nothing in RouteCast.
Needs HERE_API_KEY, which is never printed. Run in the Render shell:  python backend/verify_here_low_bridges.py

Each bridge is tried with a low car, a 13 ft 6 in car and a 13 ft 6 in truck, all between the same two points.
The low car must go under the bridge, or the test proves nothing. Comparing two cars separates height from
truck bans: trucks are banned from the Syracuse road whatever their height.
"""
import json
import math
import os
import urllib.error
import urllib.parse
import urllib.request

URL = "https://router.hereapi.com/v8/routes"
TALL_CM = 412  # 13 ft 6 in is 411.48 cm. Rounded up, so the vehicle is never treated as shorter than it is.

# "under" lists points on the road below the bridge, in the direction of travel.
# Durham and Raleigh: OpenStreetMap ways 165260269 and 1428107435, both tagged maxheight 12'4".
# Syracuse: Wikipedia coordinates, 10 ft 9 in per NYSDOT.
BRIDGES = [
    {"name": "Durham NC, S Gregson St, 12'4\" (one-way southbound)", "low_cm": 330, "near_m": 12,
     "origin": (35.9998832, -78.9093841), "destination": (35.9974566, -78.9102979),
     "under": [(35.9991607, -78.9100580), (35.9990792, -78.9101333), (35.9990044, -78.9101981)]},
    {"name": "Raleigh NC, W Peace St, 12'4\"", "low_cm": 330, "near_m": 12,
     "origin": (35.7886448, -78.6489962), "destination": (35.7881442, -78.6403283),
     "under": [(35.7886505, -78.6458555), (35.7886517, -78.6458046)]},
    {"name": "Syracuse NY, Onondaga Lake Pkwy, 10'9\"", "low_cm": 280, "near_m": 35,
     "origin": (43.1005714, -76.2023286), "destination": (43.0687, -76.1725),
     "under": [(43.0905222, -76.1935722)]},
]
ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"


def decode(encoded):
    """HERE flexible polyline to a list of (lat, lon)."""
    values, acc, shift = [], 0, 0
    for char in encoded:
        bits = ALPHABET.index(char)
        acc |= (bits & 31) << shift
        if bits & 32:
            shift += 5
        else:
            values.append(acc)
            acc = shift = 0
    if shift or len(values) < 2 or values[0] != 1:
        raise ValueError("bad polyline")
    factor, stride = 10 ** (values[1] & 15), 3 if (values[1] >> 4) & 7 else 2
    points, lat, lon = [], 0, 0
    signed = lambda v: (v >> 1) ^ -(v & 1)
    for i in range(2, len(values) - stride + 1, stride):
        lat += signed(values[i])
        lon += signed(values[i + 1])
        points.append((lat / factor, lon / factor))
    return points


def nearest(route, spot):
    """(metres from spot to the route line, how far along the route that is)."""
    ky = 111195
    kx = ky * math.cos(math.radians(spot[0]))
    xy = [((lon - spot[1]) * kx, (lat - spot[0]) * ky) for lat, lon in route]
    best = (float("inf"), 0)
    for i in range(1, len(xy)):
        (ax, ay), (bx, by) = xy[i - 1], xy[i]
        dx, dy = bx - ax, by - ay
        length = dx * dx + dy * dy
        t = max(0, min(1, -(ax * dx + ay * dy) / length)) if length else 0
        best = min(best, (math.hypot(ax + t * dx, ay + t * dy), i - 1 + t))
    return best


def goes_under(route, bridge):
    hits = [nearest(route, spot) for spot in bridge["under"]]
    order = [along for _, along in hits]
    return all(gap <= bridge["near_m"] for gap, _ in hits) and order == sorted(order)


def ask(bridge, mode, height_cm, key):
    params = {"apikey": key, "transportMode": mode, "routingMode": "fast", "departureTime": "any",
              "origin": "%f,%f" % bridge["origin"], "destination": "%f,%f" % bridge["destination"],
              "return": "summary,polyline", "spans": "notices", "vehicle[height]": height_cm}
    try:
        with urllib.request.urlopen(URL + "?" + urllib.parse.urlencode(params), timeout=20) as response:
            return json.load(response)
    except urllib.error.HTTPError as exc:  # The address holds the key, so only the status is reported.
        return {"error": "HTTP %d" % exc.code}
    except Exception as exc:
        return {"error": type(exc).__name__}


def judge(data, bridge):
    if data.get("error"):
        return {"result": "ERROR", "detail": data["error"]}
    if not data.get("routes"):
        return {"result": "NO ROUTE", "detail": ",".join(n.get("code", "?") for n in data.get("notices", []))}
    sections = data["routes"][0].get("sections", [])
    try:
        route = [point for s in sections for point in decode(s["polyline"])]
    except (KeyError, ValueError):
        return {"result": "ERROR", "detail": "no readable route line"}
    notices = [n for s in sections for n in s.get("notices", [])]
    heights = sorted({d["maxHeight"] for n in notices for d in n.get("details", []) if d.get("maxHeight")})
    critical = sorted({n.get("code", "?") for n in notices if n.get("severity") == "critical"})
    under = goes_under(route, bridge)
    result = ("UNDER, WARNED" if critical else "UNDER") if under else ("OTHER ROAD, WARNED" if critical else "AVOIDS")
    return {"result": result, "metres": sum(s.get("summary", {}).get("length", 0) for s in sections),
            "gap_m": round(min(nearest(route, spot)[0] for spot in bridge["under"])),
            "critical": critical, "max_height_cm": heights}


def verdict(low, tall, truck):
    """HEIGHT needs the low car under the bridge and the tall one either kept away or warned."""
    if low["result"] != "UNDER":
        return "INVALID TEST: the low car did not go under the bridge, so this proves nothing"
    if "UNDER" in (tall["result"], truck["result"]):
        return "UNSAFE: HERE sent a 13'6\" vehicle under the bridge with no warning"
    if any(r["result"] in ("ERROR", "NO ROUTE") for r in (tall, truck)):
        return "UNCLEAR: a tall-vehicle request did not return a route"
    if tall["result"] == "AVOIDS" and truck["result"] == "AVOIDS":
        return "PASS: height alone moved the route off the bridge"
    return "WARNED ONLY: HERE did not avoid it cleanly but flagged the route as breaking a restriction"


def main(fetch=ask):
    key = os.environ.get("HERE_API_KEY")
    if not key:
        print("HERE_API_KEY is not set here. Run this in the routecast-backend shell.")
        return []
    outcomes = []
    for bridge in BRIDGES:
        print("\n" + bridge["name"])
        results = []
        for label, mode, height in (("low car", "car", bridge["low_cm"]), ("13'6\" car", "car", TALL_CM), ("13'6\" truck", "truck", TALL_CM)):
            found = judge(fetch(bridge, mode, height, key), bridge)
            results.append(found)
            print("  %-12s %-19s %s" % (label, found["result"], {k: v for k, v in found.items() if k != "result" and v not in ([], "")}))
        outcomes.append(verdict(*results))
        print("  => " + outcomes[-1])
    print("\nPassed %d of %d. Three bridges cannot prove every bridge is mapped." % (sum(o.startswith("PASS") for o in outcomes), len(BRIDGES)))
    return outcomes


if __name__ == "__main__":
    main()
