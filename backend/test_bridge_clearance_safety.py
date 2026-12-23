import asyncio
import importlib.util
from pathlib import Path
from unittest.mock import patch

spec = importlib.util.spec_from_file_location("bridge", Path(__file__).resolve().parent / "services" / "bridge_height_service.py")
bridge = importlib.util.module_from_spec(spec)
import sys
sys.modules[spec.name] = bridge
spec.loader.exec_module(bridge)

def test_parsing_and_nodes():
    assert abs(bridge.parse_maxheight("12'4\"") - 3.7592) < 0.01
    assert abs(bridge.parse_maxheight("3.8") - 3.8) < 0.001
    route = [(35.999, -78.910), (35.9992, -78.910)]
    elements = [{"type": "node", "id": 42, "lat": 35.9991, "lon": -78.910, "tags": {"maxheight": "12'4\""}}]
    found = bridge.extract_bridge_data(elements, route)
    assert len(found) == 1 and found[0].clearance_ft < 13.5
    assert bridge.extract_bridge_data(elements, [(27.2, -80.8)]) == []

def test_way_geometry():
    route = [(35.999, -78.910)]
    elements = [{"type":"way","id":3,"tags":{"maxheight:legal":"3.7"},"geometry":[{"lat":35.999,"lon":-78.910},{"lat":35.9991,"lon":-78.910}]}]
    assert len(bridge.extract_bridge_data(elements, route)) == 1

async def failed(*args, **kwargs):
    raise bridge.OverpassUnavailable("simulated outage")

def test_failure_is_not_all_clear():
    bridge._BRIDGE_CACHE.clear()
    with patch.object(bridge, "_do_bridge_lookup", failed):
        alerts, succeeded = asyncio.run(bridge.get_bridge_clearances_for_route_with_status("test-route-unique", 13.5))
    assert alerts == [] and succeeded is False

if __name__ == "__main__":
    test_parsing_and_nodes()
    test_way_geometry()
    test_failure_is_not_all_clear()
    print("PASS: bridge node/way parsing, proximity and outage safety")
