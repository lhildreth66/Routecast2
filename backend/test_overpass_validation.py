"""No paid provider calls: regression tests for safety-sensitive JSON validation."""
import pytest
import importlib.util
from pathlib import Path

# Load this standalone validator without importing the services package, whose
# __init__ imports unrelated production authentication dependencies.
_spec = importlib.util.spec_from_file_location(
    "overpass_validation", Path(__file__).parent / "services" / "overpass_validation.py"
)
_validator = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(_validator)
InvalidOverpassPayload = _validator.InvalidOverpassPayload
validate_overpass_payload = _validator.validate_overpass_payload
fetch_validated_overpass = _validator.fetch_validated_overpass


@pytest.mark.parametrize("payload", [
    None, [], {}, {"elements": None}, {"elements": {}},
    {"elements": [], "remark": "runtime error: Query timed out"},
    {"elements": [], "error": "unavailable"},
    {"elements": [None]}, {"elements": [{"type": "way"}]},
    {"elements": [{"type": "node", "lat": 91, "lon": 0}]},
    {"elements": [{"type": "node", "lat": float("nan"), "lon": 0}]},
    {"elements": [{"type": "node", "lat": 1, "lon": 2, "tags": []}]},
])
def test_reject_incomplete_or_invalid_payload(payload):
    with pytest.raises(InvalidOverpassPayload):
        validate_overpass_payload(payload)


def test_valid_empty_and_center_payload():
    for data in (
        {"elements": []},
        {"elements": [{"type": "way", "center": {"lat": 0, "lon": 0}}]},
    ):
        assert validate_overpass_payload(data) is data


def test_bridge_requires_all_referenced_nodes():
    data = {"elements": [
        {"type": "way", "nodes": [1, 2], "tags": {"maxheight": "3.5"}},
        {"type": "node", "id": 1, "lat": 35.0, "lon": -78.0},
    ]}
    with pytest.raises(InvalidOverpassPayload):
        validate_overpass_payload(data, geometry="bridge")
    data["elements"].append({"type": "node", "id": 2, "lat": 35.1, "lon": -78.1})
    assert validate_overpass_payload(data, geometry="bridge") is data


import asyncio


class FakeResponse:
    def __init__(self, data):
        self.data = data

    def raise_for_status(self):
        pass

    def json(self):
        return self.data


def test_mirror_with_error_remark_is_not_selected():
    calls = []

    async def post(url):
        calls.append(url)
        return FakeResponse({"elements": [], **({"remark": "timeout"} if url == "bad" else {})})

    assert asyncio.run(fetch_validated_overpass(post, ["bad", "good"])) == {"elements": []}
    assert calls == ["bad", "good"]


def test_all_invalid_mirrors_raise():
    async def post(url):
        return FakeResponse({"error": "busy"})

    with pytest.raises(InvalidOverpassPayload):
        asyncio.run(fetch_validated_overpass(post, ["one", "two"]))


def test_slow_mirrors_do_not_multiply_total_deadline():
    calls = []

    async def post(url):
        calls.append(url)
        await asyncio.sleep(10)

    with pytest.raises(InvalidOverpassPayload):
        asyncio.run(fetch_validated_overpass(
            post, ["a", "b", "c"], total_timeout=0.025, attempt_timeout=1
        ))
    assert calls == ["a"]
