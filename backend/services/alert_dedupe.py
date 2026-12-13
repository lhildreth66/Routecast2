"""Identity helpers for NWS weather alerts.

An alert's NWS id is the primary identity, but two real-world cases defeat id-only dedupe:
an alert with no usable id, and the same alert re-issued under a different id. Both are
handled by a content key built from the fields a driver would see as "the same alert".
"""
import hashlib
import re
from typing import Any, Dict, Optional


def _norm(value: Optional[Any]) -> str:
    return re.sub(r"\s+", " ", str(value or "")).strip().lower()


def _norm_time(value: Optional[Any]) -> str:
    """Timestamps are compared as given (trimmed); NWS emits them in one consistent format
    per product, and re-parsing risks collapsing alerts whose times genuinely differ."""
    return _norm(value)


def alert_content_key(props: Dict[str, Any]) -> str:
    """Stable key for 'the same alert regardless of id'. Different area, onset or expiry
    produce a different key so a distinct hazard is never hidden."""
    return "|".join(
        [
            _norm(props.get("event")),
            _norm(props.get("areaDesc") or props.get("areas")),
            _norm_time(props.get("onset") or props.get("effective")),
            _norm_time(props.get("ends") or props.get("expires")),
            _norm(props.get("senderName") or props.get("source")),
        ]
    )


def stable_fallback_alert_id(props: Dict[str, Any]) -> str:
    """Deterministic id for a feature that carries none, so the same alert fetched at
    several route points maps to one id instead of a new random one each time."""
    digest = hashlib.sha1(alert_content_key(props).encode("utf-8")).hexdigest()[:16]
    return f"gen-{digest}"
