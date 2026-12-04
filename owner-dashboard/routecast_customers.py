"""RouteCast customer columns and summary figures for the owner dashboard."""
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo

EASTERN = ZoneInfo("America/New_York")
PREMIUM = {"active", "trialing", "canceling"}

COLUMNS = {
    "name": "Name",
    "email": "Email",
    "created_at": "Registered (ET)",
    "email_verified": "Email verification",
    "subscription_status": "Subscription status",
    "subscription_plan": "Plan",
    "subscription_provider": "Billing platform",
    "subscription_started_at": "Started (ET)",
    "subscription_expiration": "Expiration (ET)",
    "subscription_auto_renew": "Auto-renew",
    "subscription_environment": "Environment",
}


def parse_date(value):
    if not isinstance(value, str):
        return None
    try:
        date = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return None
    return date if date.tzinfo else date.replace(tzinfo=timezone.utc)


def format_eastern(date, missing="—"):
    return missing if date is None else date.astimezone(EASTERN).strftime("%Y-%m-%d %I:%M %p %Z")


def status_label(user):
    return str(user.get("subscription_status") or "inactive").replace("_", " ").capitalize()


def provider_label(user):
    return {"apple": "Apple App Store", "google": "Google Play", "stripe": "Stripe",
            "admin": "Complimentary"}.get(user.get("subscription_provider"), "—")


def plan_label(user):
    return {"monthly": "Monthly", "yearly": "Annual"}.get(user.get("subscription_plan"), "—")


def auto_renew_label(user):
    return {True: "On", False: "Off"}.get(user.get("subscription_auto_renew"), "—")


def environment_label(user):
    value = user.get("subscription_environment")
    return value.capitalize() if isinstance(value, str) and value else "—"


def row_values(user):
    return (
        user.get("name") or "—",
        user["email"],
        format_eastern(parse_date(user.get("created_at"))),
        {True: "Verified", False: "Unverified"}.get(user.get("email_verified"), "Unknown"),
        status_label(user),
        plan_label(user),
        provider_label(user),
        format_eastern(parse_date(user.get("subscription_started_at"))),
        format_eastern(parse_date(user.get("subscription_expiration"))),
        auto_renew_label(user),
        environment_label(user),
    )


def sort_value(user, column):
    if column == "created_at" or column in ("subscription_started_at", "subscription_expiration"):
        return parse_date(user.get(column))
    if column in ("email_verified", "subscription_auto_renew"):
        return user.get(column)
    value = user.get(column)
    return value.casefold() if isinstance(value, str) and value and value != "—" else None


def summarize(users, now=None):
    now = now or datetime.now(timezone.utc)
    today = now.astimezone(EASTERN).date()
    week_ago = now - timedelta(days=7)
    figures = dict.fromkeys((
        "total", "today", "last_7_days", "apple_paid", "apple_trial", "google", "canceling",
        "expired", "past_due", "sandbox", "needs_verification"), 0)
    for user in users:
        figures["total"] += 1
        created = parse_date(user.get("created_at"))
        if created:
            figures["today"] += created.astimezone(EASTERN).date() == today
            figures["last_7_days"] += week_ago <= created <= now
        status = user.get("subscription_status")
        provider = user.get("subscription_provider")
        sandbox = user.get("subscription_environment") == "sandbox"
        figures["sandbox"] += sandbox
        if provider == "apple" and not sandbox:
            figures["apple_paid"] += status in ("active", "canceling")
            figures["apple_trial"] += status == "trialing"
        figures["google"] += provider == "google" and status in PREMIUM
        figures["canceling"] += status == "canceling"
        figures["expired"] += status == "expired"
        figures["past_due"] += status == "past_due"
        # Premium access with no recorded provider cannot be attributed to a store.
        figures["needs_verification"] += status in PREMIUM and provider not in ("apple", "google", "stripe", "admin")
    return figures


SUMMARY_CARDS = (
    ("Total registered accounts", "total"),
    ("New registrations today (ET)", "today"),
    ("New registrations, last 7 days", "last_7_days"),
    ("Apple paid subscribers", "apple_paid"),
    ("Apple free trials", "apple_trial"),
    ("Google Play subscribers", "google"),
    ("Canceling (access until expiry)", "canceling"),
    ("Expired subscriptions", "expired"),
    ("Billing issues", "past_due"),
    ("Sandbox / test subscriptions", "sandbox"),
    ("Premium accounts needing verification", "needs_verification"),
)
