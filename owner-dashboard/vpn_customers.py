"""Emergent VPN customer classification and summary figures (read-only, no inference).

Every label is derived only from fields recorded on the account. Anything that cannot be
verified from those fields is "Needs Verification", never guessed and never "spam".
"""
import os
from functools import lru_cache
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo

EASTERN = ZoneInfo("America/New_York")

PAID = "Paid"
TRIALING = "Trialing"
EXPIRED = "Expired"
COMPLIMENTARY = "Complimentary"
NO_SUBSCRIPTION = "Registered – No Subscription"
NEEDS_VERIFICATION = "Needs Verification"
TEST = "Test / reviewer"

GENUINE_STATUSES = (PAID, TRIALING, NO_SUBSCRIPTION, EXPIRED, COMPLIMENTARY, NEEDS_VERIFICATION)

# Reserved by RFC 2606 / 6761 for documentation and testing; they can never be real customers.
RESERVED_DOMAINS = ("example.com", "example.org", "example.net")
RESERVED_SUFFIXES = (".invalid", ".test", ".example", ".localhost")

ACTIVE_STATUSES = ("active", "trialing", "canceling")
ENDED_STATUSES = ("expired", "cancelled", "canceled")


def parse_date(user, field):
    value = user.get(field)
    if not isinstance(value, str):
        return None
    try:
        date = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return None
    return date if date.tzinfo else date.replace(tzinfo=timezone.utc)


def configured_test_emails():
    """Owner-maintained list of known test and reviewer accounts (exact addresses)."""
    return {item.strip().lower() for item in os.getenv("VPN_TEST_ACCOUNT_EMAILS", "").split(",") if item.strip()}


def is_test_account(user):
    email = user.get("email")
    if isinstance(email, str) and "@" in email:
        email = email.strip().lower()
        domain = email.rsplit("@", 1)[1]
        if email in configured_test_emails() or domain in RESERVED_DOMAINS or domain.endswith(RESERVED_SUFFIXES):
            return True
    return user.get("subscription_environment") == "sandbox"


def classify(user, now=None):
    now = now or datetime.now(timezone.utc)
    if is_test_account(user):
        return TEST
    status = user.get("subscription_status")
    status = status.strip().lower() if isinstance(status, str) else ""
    provider = user.get("subscription_provider")
    premium = user.get("is_premium")
    expiration = parse_date(user, "subscription_expiration")
    lapsed = expiration is not None and expiration <= now

    if provider == "manual":
        if premium is True and status in ACTIVE_STATUSES and not lapsed:
            return COMPLIMENTARY
        return EXPIRED if status in ENDED_STATUSES or (status in ACTIVE_STATUSES and lapsed) else NEEDS_VERIFICATION
    if status in ENDED_STATUSES:
        return EXPIRED
    if status in ACTIVE_STATUSES:
        verified_store = (premium is True and provider in ("google", "apple")
                          and user.get("subscription_environment") == "production" and not lapsed)
        if not verified_store:
            return NEEDS_VERIFICATION
        if status == "trialing":
            return TRIALING
        # A canceling account with a recorded trial cannot be told apart from a canceling paid one.
        if status == "canceling" and user.get("trial_start"):
            return NEEDS_VERIFICATION
        return PAID
    if (status in ("", "unknown", "inactive") and premium is False and not provider
            and user.get("subscription_plan") in (None, "free")):
        return NO_SUBSCRIPTION
    return NEEDS_VERIFICATION


def plan_label(user):
    if user.get("subscription_provider") == "manual" and user.get("is_premium") is True:
        return "Complimentary"
    return {"monthly": "Monthly", "yearly": "Annual", "annual": "Annual"}.get(user.get("subscription_plan"), "—")


def provider_label(user):
    provider = user.get("subscription_provider")
    return {"google": "Google Play", "apple": "Apple", "manual": "Manual", "stripe": "Stripe",
            "revenuecat": "Store not identified"}.get(provider, "Not recorded")


def start_date(user):
    return parse_date(user, "subscription_start") or parse_date(user, "trial_start")


def expiration_date(user):
    return parse_date(user, "subscription_expiration")


def format_eastern(date, missing="Not recorded"):
    if date is None:
        return missing
    return date.astimezone(EASTERN).strftime("%Y-%m-%d %I:%M %p %Z")


def summarize(users, now=None):
    """Counts for genuine customers; known test and reviewer accounts are reported separately."""
    now = now or datetime.now(timezone.utc)
    today = now.astimezone(EASTERN).date()
    week_ago = now - timedelta(days=7)
    genuine = {"total": 0, "today": 0, "last_7_days": 0, **{status: 0 for status in GENUINE_STATUSES}}
    test = {"total": 0}
    for user in users:
        status = classify(user, now)
        if status == TEST:
            test["total"] += 1
            continue
        genuine["total"] += 1
        genuine[status] += 1
        registered = parse_date(user, "created_at")
        # Future-dated registrations are data errors; they are not counted as recent.
        if registered is not None and registered <= now:
            genuine["today"] += registered.astimezone(EASTERN).date() == today
            genuine["last_7_days"] += registered >= week_ago
    return {"genuine": genuine, "test": test}


@lru_cache(maxsize=1)
def country_names():
    # Existing offline GeoNames dependency; no third-party location lookups.
    import geonamescache
    return {code: country["name"] for code, country in geonamescache.GeonamesCache().get_countries().items()}


def country_code(user):
    if user.get("customer_country_source") != "revenuecat_last_seen":
        return None
    value = user.get("customer_country_code")
    if not isinstance(value, str):
        return None
    code = value.strip().upper()
    if len(code) != 2 or not code.isascii() or not code.isalpha():
        return None
    return code if code in country_names() else None


def country_label(user):
    code = country_code(user)
    return country_names()[code] if code else "Unknown"


def summarize_geography(users, now=None):
    now = now or datetime.now(timezone.utc)
    groups = {}
    for user in users:
        status = classify(user, now)
        if status == TEST:
            continue
        code = country_code(user)
        group = groups.setdefault(code, {"country": country_names()[code] if code else "Unknown",
                                         "total": 0, **{s: 0 for s in GENUINE_STATUSES}})
        group["total"] += 1
        group[status] += 1
    return sorted(groups.values(), key=lambda group: (group["country"] == "Unknown",
                                                        -group["total"], group["country"]))
