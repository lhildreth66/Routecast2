"""Conservative identity helpers for NWS weather alerts."""
import hashlib
import json
import re
from typing import Any, Dict, Optional
from uuid import uuid4


def _norm(value: Any) -> str:
    return re.sub(r"\s+", " ", str(value or "")).strip().lower()


def _structured(value: Any) -> str:
    return json.dumps(value, sort_keys=True, ensure_ascii=False, separators=(",", ":")) if value is not None else ""


def alert_content_key(props: Dict[str, Any]) -> Optional[str]:
    """Cross-ID dedupe requires complete identity AND matching warning content.

    Sparse alerts must be retained separately; an update in severity, geometry,
    instructions or text may carry important new safety information.
    """
    identity = [
        _norm(props.get("event")),
        _norm(props.get("areaDesc") or props.get("areas")),
        _norm(props.get("onset") or props.get("effective")),
        _norm(props.get("ends") or props.get("expires")),
        _norm(props.get("senderName") or props.get("source")),
    ]
    description = _norm(props.get("description") or props.get("summary"))
    if not all(identity) or not description:
        return None
    fields = identity + [description] + [
        _norm(props.get(k)) for k in ("headline", "instruction", "severity",
            "urgency", "certainty", "status", "messageType", "effective", "expires", "onset", "ends")
    ] + [_structured(props.get(k)) for k in ("geocode", "affectedZones", "geometry", "parameters")]
    return json.dumps(fields, ensure_ascii=False, separators=(",", ":"))


def stable_fallback_alert_id(props: Dict[str, Any]) -> str:
    """Only collapse id-less alerts when evidence supports identity."""
    key = alert_content_key(props)
    if key is None:
        return f"gen-{uuid4().hex}"
    return "gen-" + hashlib.sha256(key.encode("utf-8")).hexdigest()[:32]
