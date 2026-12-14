"""No paid provider calls: regression tests for safety-sensitive JSON validation."""
import pytest
from services.overpass_validation import InvalidOverpassPayload, validate_overpass_payload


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
