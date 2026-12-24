"""Offline checks of the low-bridge test itself. No HERE requests are made."""
import contextlib
import io
import os
import urllib.error
from unittest import mock

import verify_here_low_bridges as v


def encode(points):
    def number(n):
        out = ""
        while n > 31:
            out += v.ALPHABET[(n & 31) | 32]
            n >>= 5
        return out + v.ALPHABET[n]
    text, last = number(1) + number(5), (0, 0)
    for point in points:
        now = tuple(round(c * 1e5) for c in point)
        for a, b in zip(now, last):
            text += number((a - b) << 1 if a >= b else ((b - a) << 1) - 1)
        last = now
    return text


def answer(points, notices=()):
    return {"routes": [{"sections": [{"polyline": encode(points), "summary": {"length": 500}, "notices": list(notices)}]}]}


BLOCK = {"code": "violatedVehicleRestriction", "severity": "critical", "details": [{"type": "restriction", "maxHeight": 375}]}


def under(b): return [b["origin"], *b["under"], b["destination"]]
def around(b): return [b["origin"], (b["origin"][0] + 0.004, b["origin"][1] + 0.004), (b["destination"][0] + 0.004, b["destination"][1] + 0.004), b["destination"]]


def run(tall, truck=None, low=None):
    def fetch(b, mode, height, key):
        return (low or (lambda b: answer(under(b))))(b) if height < v.TALL_CM else (truck or tall if mode == "truck" else tall)(b)
    screen = io.StringIO()
    with mock.patch.dict(os.environ, HERE_API_KEY="secret-key"), contextlib.redirect_stdout(screen):
        outcomes = v.main(fetch)
    assert "secret-key" not in screen.getvalue()
    return {o.split(":")[0] for o in outcomes}


def test_decoder_matches_heres_published_example():
    got = v.decode("BFoz5xJ67i1B1B7PzIhaxL7Y")
    assert [tuple(round(c, 5) for c in p) for p in got] == [(50.10228, 8.69821), (50.10201, 8.69567), (50.10063, 8.69150), (50.09878, 8.68752)]


def test_verdicts():
    assert run(lambda b: answer(around(b))) == {"PASS"}
    assert run(lambda b: answer(under(b))) == {"UNSAFE"}
    assert run(lambda b: answer(around(b)), truck=lambda b: answer(under(b))) == {"UNSAFE"}
    assert run(lambda b: answer(under(b), [BLOCK])) == {"WARNED ONLY"}
    assert run(lambda b: {"error": "HTTP 429"}) == {"UNCLEAR"}
    assert run(lambda b: {"routes": [], "notices": [{"code": "noRouteFound"}]}) == {"UNCLEAR"}


def test_a_route_that_misses_the_bridge_or_runs_backwards_proves_nothing():
    assert run(lambda b: answer(around(b)), low=lambda b: answer(around(b))) == {"INVALID TEST"}
    durham = v.BRIDGES[0]
    assert v.goes_under(under(durham), durham) and not v.goes_under(under(durham)[::-1], durham)


def test_failed_request_never_shows_the_key():
    with mock.patch("urllib.request.urlopen", side_effect=urllib.error.HTTPError("https://x/?apikey=secret-key", 401, "no", {}, None)):
        assert v.ask(v.BRIDGES[0], "car", 330, "secret-key") == {"error": "HTTP 401"}


if __name__ == "__main__":
    for name, check in list(globals().items()):
        if name.startswith("test_"):
            check()
            print("PASS", name)
