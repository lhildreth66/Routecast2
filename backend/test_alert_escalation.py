from datetime import datetime, timedelta, timezone

from notifications.alert_escalation import evaluate_escalation, severity_rank

NOW = datetime(2026, 12, 5, 18, 0, tzinfo=timezone.utc)


def sent(minutes_ago, band="within_15", severity="Severe", distance=12.0):
    return {"sent_at": NOW - timedelta(minutes=minutes_ago), "band": band, "severity": severity, "distance_miles": distance}


def decide(prior, **kw):
    args = dict(severity="Severe", band="within_15", distance_miles=12.0, now=NOW)
    args.update(kw)
    return evaluate_escalation(prior, **args)


def test_first_notification_is_always_allowed():
    assert decide([]).send and decide([]).reason == "first_notification"


def test_closer_band_renotifies():
    d = decide([sent(90)], band="within_5", distance_miles=3.0)
    assert d.send and d.reason == "closer_band"


def test_higher_severity_renotifies():
    d = decide([sent(90, severity="Severe")], severity="Extreme")
    assert d.send and d.reason == "severity_increase"


def test_significantly_closer_within_the_same_band_renotifies():
    d = decide([sent(90, distance=14.0)], distance_miles=8.0)
    assert d.send and d.reason == "approaching"


def test_small_movement_or_same_conditions_do_not_renotify():
    assert not decide([sent(90, distance=12.0)], distance_miles=10.5).send
    d = decide([sent(90)])
    assert not d.send and d.reason == "no_meaningful_change"


def test_lower_severity_or_further_away_never_renotifies():
    assert not decide([sent(90, severity="Extreme")], severity="Severe").send
    assert not decide([sent(90, band="within_5", distance=3.0)], band="within_15", distance_miles=14.0).send


def test_min_gap_blocks_rapid_repeats_even_when_escalated():
    d = decide([sent(10)], band="within_5", distance_miles=3.0)
    assert not d.send and d.reason == "min_gap_not_elapsed"


def test_cap_per_alert_stops_a_runaway_sequence():
    prior = [sent(600, severity="Minor"), sent(300, severity="Moderate"), sent(120, severity="Severe")]
    d = decide(prior, severity="Extreme", band="within_5", distance_miles=1.0)
    assert not d.send and d.reason == "max_notifications_reached"


def test_boundary_hovering_cannot_flip_flop():
    # Already notified at within_5; storm drifts to within_15 and back to within_5: never again.
    prior = [sent(200, band="within_15", distance=12.0), sent(100, band="within_5", distance=3.0)]
    assert not decide(prior, band="within_15", distance_miles=9.0).send
    assert not decide(prior, band="within_5", distance_miles=4.0).send


def test_unknown_earlier_severity_never_counts_as_an_increase():
    # Records written before severity was stored must not trigger a flood on rollout.
    legacy = {"sent_at": NOW - timedelta(minutes=90), "band": "within_15", "distance_miles": 12.0}
    assert not decide([legacy], severity="Extreme").send
    assert decide([legacy], band="within_5", distance_miles=3.0).send  # band escalation still works


def test_sends_older_than_24h_do_not_count():
    d = decide([sent(60 * 30)], severity="Severe")
    assert d.send and d.reason == "first_notification"


def test_accepts_iso_strings_and_naive_datetimes():
    prior = [{"sent_at": (NOW - timedelta(minutes=90)).isoformat(), "band": "within_15", "distance_miles": 12.0}]
    assert decide(prior, band="within_5", distance_miles=3.0).send
    naive = [{"sent_at": (NOW - timedelta(minutes=90)).replace(tzinfo=None), "band": "within_15", "distance_miles": 12.0}]
    assert decide(naive, band="within_5", distance_miles=3.0).send


def test_severity_rank_ordering():
    assert severity_rank("Extreme") > severity_rank("Severe") > severity_rank("Moderate") > severity_rank("Minor") > severity_rank(None) == 0
