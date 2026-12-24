"""Runs the new truck and RV routing against the real HERE service: 3 requests, nothing saved or changed.
Needs HERE_API_KEY, which is never printed. Works beside here_routing.py or from the backend folder."""
import asyncio

try:
    import here_routing as here
except ImportError:
    from services import here_routing as here

NORTH, SOUTH = {"lat": 35.9998832, "lon": -78.9093841}, {"lat": 35.9974566, "lon": -78.9102979}
BRIDGE = (35.9990792, -78.9101333)


async def main():
    for label, vehicle, height, stop in (("13'6\" semi", "semi", 13.5, None), ("13'6\" RV", "rv", 13.5, None), ("13'6\" semi, start on the bridge street's block", "semi", 13.5, [{"lat": 35.9991189, "lon": -78.9100989}])):
        try:
            route = await here.height_aware_route(NORTH, SOUTH, stop, height_ft=height, vehicle_type=vehicle)
        except here.HereUnavailable as exc:
            print(f"\n{label}: FAILED, {exc}")
            continue
        line = here.polyline.decode(route["geometry"], 6)
        steps = [s for leg in route["legs"] for s in leg["steps"]]
        print(f"\n{label}: {route['transport_mode']} rules, {route['distance'] / 1609.344:.1f} mi, {round(min(here._miles(p, BRIDGE) for p in line) * 1609)} m from the bridge at closest")
        for step in steps:
            print("   ", step["name"] or "(no name)", "|", step["maneuver"]["instruction"])
        print("  limits:", [r["warning"] for r in route["restrictions"]] or "none reported", "| other:", route["other_restrictions"] or "none")


if __name__ == "__main__":
    asyncio.run(main())
