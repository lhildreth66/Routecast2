"""Regression tests for OSM node-based clearance restrictions."""
from services.bridge_height_service import extract_bridge_data, meters_to_feet

def test_node_height_restriction_is_detected_on_route():
    points = [(35.99908, -78.91013), (35.99910, -78.91014)]
    elements = [{"type": "node", "id": 1234, "lat": 35.99909,
                 "lon": -78.91013, "tags": {"maxheight": "12'4\"",
                 "name": "Gregson Street clearance"}}]
    result = extract_bridge_data(elements, points)
    assert len(result) == 1
    assert result[0].clearance_ft < 13.5
    assert result[0].osm_id == 1234

def test_node_legal_height_is_detected():
    points = [(35.99908, -78.91013)]
    elements = [{"type": "node", "id": 55, "lat": 35.99908,
                 "lon": -78.91013, "tags": {"maxheight:legal": "3.7"}}]
    result = extract_bridge_data(elements, points)
    assert len(result) == 1
    assert abs(result[0].clearance_ft - meters_to_feet(3.7)) < 0.01

def test_unrelated_node_is_not_reported():
    points = [(35.99908, -78.91013)]
    elements = [{"type": "node", "id": 88, "lat": 36.1,
                 "lon": -78.9, "tags": {"maxheight": "3.5"}}]
    assert extract_bridge_data(elements, points) == []
