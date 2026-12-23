"""Run one controlled HERE truck-routing probe from Render Shell.

Usage:
    cd backend && python probe_here_truck_route.py

Never prints or stores the API key. Does not change production route selection.
"""
import asyncio
import json
from services.here_truck_routing import calculate_truck_route, HereRoutingError

async def main():
    # Known low-clearance bridge area: Gregson Street, Durham, NC.
    # This is an API-access smoke test, NOT proof of clearance accuracy.
    origin = (35.9979, -78.9101)
    destination = (36.0020, -78.9101)
    try:
        result = await calculate_truck_route(origin, destination, vehicle_height_ft=13.5)
    except (HereRoutingError, ValueError) as exc:
        print("HERE_PROBE_FAILED:", str(exc))
        return
    print("HERE_PROBE_OK:", json.dumps(result, separators=(",", ":")))
    print("IMPORTANT: Route returned does not establish that bridge clearance is verified.")

if __name__ == "__main__":
    asyncio.run(main())
