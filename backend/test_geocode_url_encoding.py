"""Item 67: intersection/street text must be URL-encoded before it goes into the Mapbox path.

An intersection typed as 'Gregson St / W Main St' or with '#'/'?' used to corrupt the request
path, so the geocoder looked up a different (or no) place. Live Mapbox verification is not
possible here (no token in this environment); these tests pin the request that is sent.
"""
import asyncio

import pytest

from providers import real_providers


class _FakeResponse:
    status_code = 200
    text = ""

    def raise_for_status(self):
        pass

    def json(self):
        return {"features": [{"center": [-78.9, 36.0], "place_name": "x", "text": "x", "context": []}]}


def _install_fake_client(monkeypatch, seen):
    class _FakeClient:
        def __init__(self, *a, **k):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *exc):
            return False

        async def get(self, url, params=None, **kw):
            seen.append(url)
            return _FakeResponse()

    monkeypatch.setattr(real_providers.httpx, "AsyncClient", _FakeClient)
    monkeypatch.setattr(real_providers, "MAPBOX_ACCESS_TOKEN", "test-token")


TRICKY = [
    ("Gregson St / W Main St, Durham, NC", "Gregson%20St%20%2F%20W%20Main%20St%2C%20Durham%2C%20NC"),
    ("Gregson St & W Main St", "Gregson%20St%20%26%20W%20Main%20St"),
    ("Apt #2 100 Main St", "Apt%20%232%20100%20Main%20St"),
    ("What? St", "What%3F%20St"),
]


@pytest.mark.parametrize("text,encoded", TRICKY)
def test_route_geocode_encodes_the_location(monkeypatch, text, encoded):
    seen = []
    _install_fake_client(monkeypatch, seen)
    result = asyncio.run(real_providers.MapboxGeocodeProvider().geocode(text))
    assert result == {"lon": -78.9, "lat": 36.0}
    assert seen == [f"https://api.mapbox.com/geocoding/v5/mapbox.places/{encoded}.json"]


def test_poi_search_encodes_the_query(monkeypatch):
    seen = []
    _install_fake_client(monkeypatch, seen)
    asyncio.run(real_providers.MapboxGeocodeProvider().search_pois(36.0, -78.9, "Joe's / Diner #1"))
    assert seen == ["https://api.mapbox.com/geocoding/v5/mapbox.places/Joe%27s%20%2F%20Diner%20%231.json"]


def test_plain_addresses_are_unchanged_in_meaning(monkeypatch):
    seen = []
    _install_fake_client(monkeypatch, seen)
    asyncio.run(real_providers.MapboxGeocodeProvider().geocode("Durham, NC"))
    assert seen == ["https://api.mapbox.com/geocoding/v5/mapbox.places/Durham%2C%20NC.json"]
