"""Conservative validation for safety-sensitive Overpass lookups."""
import math


class InvalidOverpassPayload(ValueError):
    """A response cannot be used as evidence of an empty search."""


def _coordinates(value):
    if not isinstance(value, dict):
        return False
    lat, lon = value.get("lat"), value.get("lon")
    return (
        type(lat) in (int, float) and type(lon) in (int, float)
        and math.isfinite(lat) and math.isfinite(lon)
        and -90 <= lat <= 90 and -180 <= lon <= 180
    )


def validate_overpass_payload(payload, *, geometry="center"):
    """Reject error/partial JSON, even with HTTP 200 or an empty elements array.

    Center queries return nodes or ways with centers. Bridge queries return
    ways and their recursively fetched nodes. A valid empty list is allowed;
    it means only that this query returned no mapped results, not road safety.
    """
    if not isinstance(payload, dict):
        raise InvalidOverpassPayload("Overpass response is not an object")
    if any(payload.get(key) for key in ("remark", "error", "errors")):
        raise InvalidOverpassPayload("Overpass reported an error or incomplete result")
    elements = payload.get("elements")
    if not isinstance(elements, list):
        raise InvalidOverpassPayload("Overpass elements array is missing or invalid")
    nodes = set()
    for element in elements:
        if not isinstance(element, dict) or element.get("type") not in ("node", "way"):
            raise InvalidOverpassPayload("Unexpected Overpass element")
        tags = element.get("tags", {})
        if not isinstance(tags, dict) or any(not isinstance(v, str) for v in tags.values()):
            raise InvalidOverpassPayload("Invalid Overpass tags")
        if element["type"] == "node":
            if not _coordinates(element):
                raise InvalidOverpassPayload("Missing or invalid node coordinates")
            if geometry == "bridge":
                node_id = element.get("id")
                if type(node_id) is not int:
                    raise InvalidOverpassPayload("Missing bridge node identifier")
                nodes.add(node_id)
        elif geometry == "center" and not _coordinates(element.get("center")):
            raise InvalidOverpassPayload("Missing or invalid way center")
    if geometry == "bridge":
        for element in elements:
            if element["type"] == "way":
                refs = element.get("nodes")
                if not isinstance(refs, list) or len(refs) < 2 or any(
                    type(ref) is not int or ref not in nodes for ref in refs
                ):
                    raise InvalidOverpassPayload("Incomplete bridge way geometry")
    return payload
