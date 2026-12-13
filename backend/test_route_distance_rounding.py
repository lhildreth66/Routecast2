"""Item 66: short routes must not be rounded down to 0.0 miles in the API response."""
from server import round_route_miles


def test_sub_mile_routes_keep_two_decimals():
    assert round_route_miles(0.04) == 0.04
    assert round_route_miles(0.327) == 0.33


def test_a_real_route_is_never_rounded_to_zero():
    # 0.004 mi is ~21 ft: still a real, non-zero route.
    assert round_route_miles(0.004) > 0


def test_longer_routes_keep_the_existing_one_decimal():
    assert round_route_miles(1.0) == 1.0
    assert round_route_miles(47.26) == 47.3
    assert round_route_miles(912.84) == 912.8


def test_zero_and_negative_stay_zero():
    assert round_route_miles(0) == 0.0
    assert round_route_miles(-2) == 0.0
