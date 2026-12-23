"""Conservative validation for safety-sensitive Overpass lookups."""
import asyncio
import logging
import math

logger = logging.getLogger(__name__)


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


async def fetch_validated_overpass(post, urls, *, geometry="center",
                                  total_timeout=40.0, attempt_timeout=15.0):
    """Try mirrors within a single wall-clock budget, accepting valid data only.

    The callable must accept a URL and return an HTTP response. Cancellation of
    the calling task is propagated. No error payload is cached or returned as
    a successful empty result.
    """
    loop = asyncio.get_running_loop()
    deadline = loop.time() + total_timeout
    last_error = None
    for url in urls:
        remaining = deadline - loop.time()
        if remaining <= 0:
            break
        try:
            response = await asyncio.wait_for(
                post(url), timeout=min(attempt_timeout, remaining)
            )
            response.raise_for_status()
            return validate_overpass_payload(response.json(), geometry=geometry)
        except Exception as exc:
            last_error = exc
            logger.warning("Safety lookup mirror failed: %s (%s)", url, type(exc).__name__)
    raise InvalidOverpassPayload("No complete Overpass response within lookup deadline") from last_error
