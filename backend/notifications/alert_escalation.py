"""Decides whether an NWS alert that was already pushed to a route monitor deserves another push.

Policy (applies only to an alert id that already has a recorded send for this monitor):
  * Notify again only when the hazard MEANINGFULLY escalated beyond everything already sent:
      - closer band      (within_15 -> within_5)
      - higher severity  (e.g. Severe -> Extreme), only when the earlier severity is known
      - approaching      (>= APPROACH_MIN_MILES closer than the closest distance already notified)
  * Never repeat noise:
      - at least ESCALATION_MIN_GAP_MINUTES since the last push for this alert
      - at most MAX_NOTIFICATIONS_PER_ALERT pushes per alert within LOOKBACK_MINUTES
      - escalation is measured against the MAX level already sent, so a storm hovering at a band
        boundary (within_5 -> within_15 -> within_5) can never re-notify.
Pure functions only, so the policy is unit-tested without Mongo or NWS.
"""
from __future__ import annotations

import os
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, Iterable, Optional

SEVERITY_RANK = {"minor": 1, "moderate": 2, "severe": 3, "extreme": 4}
BAND_RANK = {"within_15": 1, "within_5": 2}

LOOKBACK_MINUTES = 24 * 60
ESCALATION_MIN_GAP_MINUTES = int(os.environ.get("ROUTE_ALERTS_ESCALATION_MIN_GAP_MIN", "30"))
MAX_NOTIFICATIONS_PER_ALERT = int(os.environ.get("ROUTE_ALERTS_MAX_PER_ALERT", "3"))
APPROACH_MIN_MILES = float(os.environ.get("ROUTE_ALERTS_APPROACH_MIN_MILES", "5"))


@dataclass(frozen=True)
class EscalationDecision:
    send: bool
    reason: str


def severity_rank(severity: Optional[str]) -> int:
    return SEVERITY_RANK.get((severity or "").strip().lower(), 0)


def _aware(value: Any) -> Optional[datetime]:
    if isinstance(value, str):
        try:
            value = datetime.fromisoformat(value.replace("Z", "+00:00"))
        except ValueError:
            return None
    if not isinstance(value, datetime):
        return None
    return value if value.tzinfo else value.replace(tzinfo=timezone.utc)


def blocked_without_distance(
    prior_sends: Iterable[Dict[str, Any]],
    *,
    now: datetime,
    min_gap_minutes: int = ESCALATION_MIN_GAP_MINUTES,
    max_notifications: int = MAX_NOTIFICATIONS_PER_ALERT,
) -> Optional[str]:
    """Cheap pre-check (no geometry needed): the reason this alert cannot be re-sent right now,
    or None when it still needs the full escalation evaluation."""
    now = _aware(now) or datetime.now(timezone.utc)
    cutoff = now - timedelta(minutes=LOOKBACK_MINUTES)
    recent = [s for s in prior_sends if s and (_aware(s.get("sent_at")) or now) >= cutoff]
    if not recent:
        return None
    if len(recent) >= max_notifications:
        return "max_notifications_reached"
    last_sent = max((_aware(s.get("sent_at")) or cutoff) for s in recent)
    if now - last_sent < timedelta(minutes=min_gap_minutes):
        return "min_gap_not_elapsed"
    return None


def evaluate_escalation(
    prior_sends: Iterable[Dict[str, Any]],
    *,
    severity: Optional[str],
    band: Optional[str],
    distance_miles: Optional[float],
    now: datetime,
    min_gap_minutes: int = ESCALATION_MIN_GAP_MINUTES,
    max_notifications: int = MAX_NOTIFICATIONS_PER_ALERT,
    approach_min_miles: float = APPROACH_MIN_MILES,
) -> EscalationDecision:
    """prior_sends: earlier pushes of this alert id to this monitor
    (keys: sent_at, band, severity, distance_miles). Returns send/suppress with a reason."""
    sends = [s for s in prior_sends if s]
    if not sends:
        return EscalationDecision(True, "first_notification")

    now = _aware(now) or datetime.now(timezone.utc)
    cutoff = now - timedelta(minutes=LOOKBACK_MINUTES)
    sends = [s for s in sends if (_aware(s.get("sent_at")) or now) >= cutoff]
    if not sends:
        return EscalationDecision(True, "first_notification")

    if len(sends) >= max_notifications:
        return EscalationDecision(False, "max_notifications_reached")

    last_sent = max((_aware(s.get("sent_at")) or cutoff) for s in sends)
    if now - last_sent < timedelta(minutes=min_gap_minutes):
        return EscalationDecision(False, "min_gap_not_elapsed")

    max_band = max((BAND_RANK.get(s.get("band") or "", 0) for s in sends), default=0)
    max_severity = max((severity_rank(s.get("severity")) for s in sends), default=0)
    distances = [d for d in (s.get("distance_miles") for s in sends) if isinstance(d, (int, float)) and d > 0]

    if BAND_RANK.get(band or "", 0) > max_band:
        return EscalationDecision(True, "closer_band")
    # Only compare severity against a KNOWN earlier severity (older records did not store it).
    if max_severity > 0 and severity_rank(severity) > max_severity:
        return EscalationDecision(True, "severity_increase")
    if (
        distances
        and isinstance(distance_miles, (int, float))
        and distance_miles > 0
        and distance_miles <= min(distances) - approach_min_miles
    ):
        return EscalationDecision(True, "approaching")
    return EscalationDecision(False, "no_meaningful_change")
