"""Height-aware routes from HERE for trucks and RVs, in the same shape as a Mapbox route.

Off unless HERE_ROUTING_ENABLED is set. Cars never come here. A failure raises HereUnavailable, so the caller
can fall back and say plainly that clearance was not verified. HERE's map can miss a bridge, so nothing here
ever reports a route as safe.
"""
import logging
import math
import os
from typing import Any, Dict, List, Optional, Tuple

import httpx
import polyline

logger = logging.getLogger(__name__)
HERE_URL = "https://router.hereapi.com/v8/routes"
ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"
DEFAULT_HEIGHT_FT = 13.5
# Truck routing also keeps vehicles off roads closed to trucks. RVs and trailers may use those roads.
CAR_RULES = {"rv", "trailer", "truck", "motorcycle"}  # "truck" is the app's id for a pickup


class HereUnavailable(RuntimeError):
    """No usable height-aware route. The message is safe to log and never holds the key."""


def enabled() -> bool:
    return os.environ.get("HERE_ROUTING_ENABLED", "0").strip().lower() in {"1", "true", "yes", "on"} and bool(os.environ.get("HERE_API_KEY"))


def transport_mode(vehicle_type: Optional[str]) -> str:
    """Trucker Mode with the vehicle left on "Car" is treated as a truck, the more cautious choice."""
    return "car" if (vehicle_type or "").strip().lower() in CAR_RULES else "truck"


def decode_flexible(encoded: str) -> List[Tuple[float, float]]:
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
        raise ValueError("unreadable HERE route line")
    factor, stride = 10 ** (values[1] & 15), 3 if (values[1] >> 4) & 7 else 2
    points, lat, lon = [], 0, 0
    for i in range(2, len(values) - stride + 1, stride):
        lat += (values[i] >> 1) ^ -(values[i] & 1)
        lon += (values[i + 1] >> 1) ^ -(values[i + 1] & 1)
        points.append((lat / factor, lon / factor))
    return points


def _miles(a: Tuple[float, float], b: Tuple[float, float]) -> float:
    lat1, lon1, lat2, lon2 = map(math.radians, (*a, *b))
    h = math.sin((lat2 - lat1) / 2) ** 2 + math.cos(lat1) * math.cos(lat2) * math.sin((lon2 - lon1) / 2) ** 2
    return 3958.8 * 2 * math.asin(min(1, math.sqrt(h)))


def _place(coords: Dict[str, Any]) -> str:
    lon = next((coords[k] for k in ("lon", "lng", "longitude") if coords.get(k) is not None), None)
    lat = next((coords[k] for k in ("lat", "latitude") if coords.get(k) is not None), None)
    if lat is None or lon is None:
        raise HereUnavailable("a stop has no coordinates")
    return f"{float(lat):.6f},{float(lon):.6f}"


def _text(value: Any) -> str:
    """HERE names come as lists of {"value": ...}."""
    if isinstance(value, list):
        value = next((v.get("value") for v in value if isinstance(v, dict) and v.get("value")), "")
    return value if isinstance(value, str) else ""


def _step(action: Dict[str, Any], spans: List[Dict[str, Any]]) -> Dict[str, Any]:
    # The road entered at a turn is the one named on the stretch that starts there.
    here = [s for s in spans if (s.get("offset") or 0) <= (action.get("offset") or 0)]
    kind, direction = action.get("action") or "continue", action.get("direction")
    return {
        "distance": action.get("length") or 0, "duration": action.get("duration") or 0,
        "name": _text(here[-1].get("names")) if here else "",
        "maneuver": {"instruction": action.get("instruction") or "Continue", "type": f"{kind} {direction}" if direction else kind},
    }


def _convert(route: Dict[str, Any], height_ft: float) -> Dict[str, Any]:
    line: List[Tuple[float, float]] = []
    legs, restrictions, other = [], [], set()
    distance = duration = 0.0
    for section in route.get("sections") or []:
        points = decode_flexible(section["polyline"])
        summary, spans = section.get("summary") or {}, section.get("spans") or []
        start_miles = distance / 1609.344
        distance += summary.get("length") or 0
        duration += summary.get("duration") or 0
        legs.append({"distance": summary.get("length") or 0, "duration": summary.get("duration") or 0,
                     "steps": [_step(a, spans) for a in section.get("actions") or []]})
        notices = section.get("notices") or []
        for number, notice in enumerate(notices):
            if notice.get("severity") != "critical":
                continue
            limits = [d["maxHeight"] for d in notice.get("details") or [] if isinstance(d.get("maxHeight"), (int, float))]
            if not limits:
                other.add(notice.get("title") or notice.get("code") or "Vehicle restriction")
                continue
            offsets = [s.get("offset", 0) for s in spans if number in (s.get("notices") or [])] or [0]
            for offset in offsets:
                offset = min(max(int(offset), 0), len(points) - 1)
                ahead = start_miles + sum(_miles(points[i], points[i + 1]) for i in range(offset))
                clearance = min(limits) / 30.48
                same = next((r for r in restrictions if r["clearance_ft"] == round(clearance, 1) and abs(r["distance_miles"] - ahead) < 0.25), None)
                if same:
                    continue
                restrictions.append({
                    "bridge_name": "Low clearance on this route", "latitude": points[offset][0], "longitude": points[offset][1],
                    "clearance_ft": round(clearance, 1), "vehicle_height_ft": height_ft,
                    # HERE only reports limits this vehicle breaks, so rounding must never hide the conflict.
                    "margin_ft": min(round(clearance - height_ft, 1), -0.1), "warning_level": "danger",
                    "distance_miles": round(ahead, 1), "highway": None, "source": "here", "confidence": "reported",
                    "warning": f"DANGER: {_feet(clearance)} limit. Your vehicle is {_feet(height_ft)}. Do not take this route.",
                })
        line.extend(points[1:] if line and line[-1] == points[0] else points)
    if len(line) < 2 or distance <= 0:
        raise ValueError("HERE route is empty")
    return {"provider": "here", "geometry": polyline.encode(line, precision=6), "distance": distance, "duration": duration,
            "legs": legs, "restrictions": sorted(restrictions, key=lambda r: r["distance_miles"]), "other_restrictions": sorted(other)}


def _feet(height: float) -> str:
    inches = math.floor(height * 12 + 0.05)
    return f"{inches // 12} ft {inches % 12} in"


async def height_aware_route(origin: Dict, destination: Dict, stops: Optional[List[Dict]], *, height_ft: Optional[float],
                             vehicle_type: Optional[str], weight_lbs: Optional[float] = None, length_ft: Optional[float] = None,
                             avoid_highways: bool = False, avoid_tolls: bool = False, alternatives: int = 0,
                             transport: Optional[httpx.AsyncBaseTransport] = None) -> Dict[str, Any]:
    height_ft = height_ft or DEFAULT_HEIGHT_FT
    if not 5 <= height_ft <= 20:
        raise HereUnavailable("vehicle height is outside 5 to 20 feet")
    mode = transport_mode(vehicle_type)
    params: List[Tuple[str, Any]] = [
        ("apikey", os.environ.get("HERE_API_KEY", "")), ("transportMode", mode), ("routingMode", "fast"), ("departureTime", "any"),
        ("origin", _place(origin)), ("destination", _place(destination)), ("units", "imperial"), ("lang", "en-US"),
        ("return", "polyline,summary,actions,instructions"), ("spans", "notices,names"),
        # Rounded up, so HERE is never told the vehicle is shorter than it is.
        ("vehicle[height]", math.ceil(round(height_ft * 30.48, 4))),
    ]
    params += [("via", _place(stop)) for stop in stops or []]
    if mode == "truck" and weight_lbs:
        params.append(("vehicle[grossWeight]", math.ceil(weight_lbs * 0.45359237)))
    if mode == "truck" and length_ft:
        params.append(("vehicle[length]", math.ceil(length_ft * 30.48)))
    avoid = [name for wanted, name in ((avoid_highways, "controlledAccessHighway"), (avoid_tolls, "tollRoad")) if wanted]
    if avoid:
        params.append(("avoid[features]", ",".join(avoid)))
    if alternatives and not stops:  # HERE offers no alternatives on trips with stops.
        params.append(("alternatives", min(alternatives, 3)))
    try:
        async with httpx.AsyncClient(timeout=12.0, transport=transport) as client:
            response = await client.get(HERE_URL, params=params)
    except httpx.HTTPError as exc:  # The request address holds the key, so only the kind of failure is kept.
        raise HereUnavailable(f"network {type(exc).__name__}") from None
    if response.status_code != 200:
        raise HereUnavailable(f"HTTP {response.status_code}")
    try:
        routes = [_convert(route, height_ft) for route in response.json().get("routes") or []]
    except (KeyError, ValueError, TypeError, IndexError, AttributeError):
        raise HereUnavailable("unreadable answer") from None
    if not routes:
        raise HereUnavailable("no route for this vehicle")
    clean = [r for r in routes if not r["restrictions"] and not r["other_restrictions"]]
    # A route that breaks no known limit always comes first. A blocked one is never offered as a choice.
    best = clean[0] if clean else routes[0]
    best["alternatives"] = [{**r, "generation_method": "here_alternative"} for r in clean if r is not best]
    best["transport_mode"] = mode
    logger.info("here_route mode=%s height_ft=%s restrictions=%s alternatives=%s", mode, height_ft, len(best["restrictions"]), len(best["alternatives"]))
    return best
