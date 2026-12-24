import asyncio
import importlib.util
import pathlib
import sys
import httpx

p = pathlib.Path(__file__).resolve().parent / "services" / "here_truck_routing.py"
spec = importlib.util.spec_from_file_location("here_truck_routing", p)
mod = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = mod
spec.loader.exec_module(mod)

def handler(request):
    assert request.url.params["transportMode"] == "truck"
    assert request.url.params["vehicle[height]"] == "412"
    assert request.url.params["apikey"] == "fake-test-key"
    return httpx.Response(200, json={"routes":[{"sections":[{"summary":{"length":1250,"duration":120},"polyline":"abc","notices":[]}]}]})

async def main():
    transport = httpx.MockTransport(handler)
    result = await mod.calculate_truck_route((35.998,-78.91),(35.999,-78.91),13.5,api_key="fake-test-key",transport=transport)
    assert result["routes"][0]["distance_m"] == 1250
    assert result["height_cm"] == 412
    assert "fake-test-key" not in repr(result)
    try:
        await mod.calculate_truck_route((0,0),(1,1),25,api_key="fake-test-key",transport=transport)
    except ValueError:
        pass
    else:
        raise AssertionError("invalid vehicle height accepted")
    print("PASS: HERE request format, height conversion, response parsing and secret redaction")

if __name__ == "__main__":
    asyncio.run(main())
