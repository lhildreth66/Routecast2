import isolation
import json
import os
import unittest
from datetime import datetime, timezone
from io import BytesIO
from unittest.mock import patch
import dashboard
import vpn_customers as vc

NOW = datetime(2026, 12, 4, 18, 0, tzinfo=timezone.utc)  # 1:00 PM Eastern


def account(email="c@gmail.com", **fields):
    return {"name": "N", "email": email, "created_at": "2026-11-01T12:00:00Z", "email_verified": True,
            "subscription_status": "unknown", "is_premium": False, **fields}


def store(status="active", provider="google", **fields):
    values = dict(subscription_status=status, subscription_provider=provider, is_premium=True,
                  subscription_environment="production", subscription_plan="monthly",
                  subscription_expiration="2027-01-01T00:00:00Z")
    values.update(fields)
    return account(**values)


class ClassificationTests(unittest.TestCase):
    def label(self, user):
        return vc.classify(user, NOW)

    def test_verified_store_subscriptions(self):
        self.assertEqual(self.label(store()), vc.PAID)
        self.assertEqual(self.label(store("trialing", "apple")), vc.TRIALING)
        self.assertEqual(self.label(store("canceling")), vc.PAID)

    def test_paid_is_not_claimed_without_verification(self):
        legacy = store()
        del legacy["subscription_environment"]
        self.assertEqual(self.label(legacy), vc.NEEDS_VERIFICATION)
        self.assertEqual(self.label(store(provider="revenuecat")), vc.NEEDS_VERIFICATION)
        self.assertEqual(self.label(store(provider="stripe")), vc.NEEDS_VERIFICATION)
        self.assertEqual(self.label(store(subscription_environment="unknown")), vc.NEEDS_VERIFICATION)
        self.assertEqual(self.label(store(is_premium=False)), vc.NEEDS_VERIFICATION)
        self.assertEqual(self.label(store(subscription_expiration="2026-12-01T00:00:00Z")), vc.NEEDS_VERIFICATION)
        self.assertEqual(self.label(store("canceling", trial_start="2026-11-01T00:00:00Z")), vc.NEEDS_VERIFICATION)

    def test_expired_complimentary_and_no_subscription(self):
        self.assertEqual(self.label(store("expired")), vc.EXPIRED)
        self.assertEqual(self.label(account(subscription_status="cancelled", subscription_provider="apple")), vc.EXPIRED)
        manual = account(subscription_status="active", subscription_provider="manual", is_premium=True)
        self.assertEqual(self.label(manual), vc.COMPLIMENTARY)
        self.assertEqual(self.label({**manual, "subscription_expiration": "2026-01-01T00:00:00Z"}), vc.EXPIRED)
        self.assertEqual(self.label(account()), vc.NO_SUBSCRIPTION)
        self.assertEqual(self.label(account(subscription_status="inactive", subscription_plan="free")), vc.NO_SUBSCRIPTION)

    def test_unknown_accounts_need_verification_and_are_never_spam(self):
        for user in (account(is_premium=None), account(subscription_plan="monthly"),
                     account(subscription_status="mystery"), account(subscription_provider="google")):
            self.assertEqual(self.label(user), vc.NEEDS_VERIFICATION)
        for label in (vc.PAID, vc.TRIALING, vc.EXPIRED, vc.COMPLIMENTARY, vc.NO_SUBSCRIPTION, vc.NEEDS_VERIFICATION, vc.TEST):
            self.assertNotIn("spam", label.lower())

    def test_known_test_and_reviewer_accounts(self):
        self.assertEqual(self.label(store(subscription_environment="sandbox")), vc.TEST)
        self.assertEqual(self.label(account("a@example.com")), vc.TEST)
        self.assertEqual(self.label(account("a@qa.invalid")), vc.TEST)
        self.assertEqual(self.label(account("Reviewer@Store.org")), vc.NO_SUBSCRIPTION)
        with patch.dict(os.environ, {"VPN_TEST_ACCOUNT_EMAILS": " reviewer@store.org , x@y.com"}):
            self.assertEqual(self.label(account("Reviewer@Store.org")), vc.TEST)
        self.assertEqual(self.label(account("notexample.com")), vc.NO_SUBSCRIPTION)

    def test_labels_do_not_invent_values(self):
        self.assertEqual(vc.plan_label(store()), "Monthly")
        self.assertEqual(vc.plan_label(store(subscription_plan="yearly")), "Annual")
        self.assertEqual(vc.plan_label(account(subscription_provider="manual", is_premium=True)), "Complimentary")
        self.assertEqual(vc.plan_label(account()), "—")
        self.assertEqual([vc.provider_label(account(subscription_provider=p)) for p in ("google", "apple", "manual", None)],
                         ["Google Play", "Apple", "Manual", "Not recorded"])
        self.assertIsNone(vc.start_date(account()))
        self.assertEqual(vc.format_eastern(None), "Not recorded")
        self.assertEqual(vc.format_eastern(NOW), "2026-12-04 01:00 PM EST")


class SummaryTests(unittest.TestCase):
    def users(self):
        return [
            store(email="paid@gmail.com", created_at="2026-12-04T15:00:00Z"),                  # today ET, paid
            store("trialing", email="trial@gmail.com", created_at="2026-12-04T04:59:00Z"),    # 11:59 PM ET Dec 3
            account("none@gmail.com", created_at="2026-12-01T12:00:00Z"),
            store("expired", email="old@gmail.com", created_at="2026-10-01T12:00:00Z"),
            account("gift@gmail.com", subscription_status="active", subscription_provider="manual", is_premium=True),
            account("odd@gmail.com", is_premium=None, created_at="2026-12-05T12:00:00Z"),      # future-dated
            account("t@example.com", created_at="2026-12-04T15:00:00Z"),
            store(email="sandbox@gmail.com", subscription_environment="sandbox", created_at="2026-12-04T15:00:00Z"),
        ]

    def test_cards_exclude_tests_and_partition_all_genuine_customers(self):
        figures = vc.summarize(self.users(), NOW)
        genuine = figures["genuine"]
        self.assertEqual(figures["test"]["total"], 2)
        self.assertEqual(genuine["total"], 6)
        self.assertEqual(genuine["today"], 1)
        self.assertEqual(genuine["last_7_days"], 3)  # future-dated and older accounts excluded
        self.assertEqual(sum(genuine[s] for s in vc.GENUINE_STATUSES), genuine["total"])
        self.assertEqual([genuine[s] for s in (vc.PAID, vc.TRIALING, vc.NO_SUBSCRIPTION, vc.EXPIRED, vc.COMPLIMENTARY, vc.NEEDS_VERIFICATION)],
                         [1, 1, 1, 1, 1, 1])

    def test_missing_registration_date_is_counted_but_not_recent(self):
        genuine = vc.summarize([account(created_at="—")], NOW)["genuine"]
        self.assertEqual((genuine["total"], genuine["today"], genuine["last_7_days"]), (1, 0, 0))


class VPNCustomerPageTests(unittest.TestCase):
    def render(self, users, sort="created_at", direction="desc", pages=1):
        def fetch(request, timeout):
            return BytesIO(json.dumps({"total": len(users), "users": users}).encode())
        with patch.object(dashboard, "urlopen", side_effect=fetch):
            return dashboard.render_customers("k", 1, sort, direction, "emergent-vpn").decode()

    def test_cards_columns_and_sorting_both_directions(self):
        users = [
            store(name="Newest", email="new@gmail.com", created_at="2026-12-03T14:00:00Z", trial_start="2026-12-03T15:00:00Z"),
            account("old@gmail.com", name="Oldest", created_at="2026-11-03T14:00:00Z"),
        ]
        page = self.render(users, direction="asc")
        self.assertLess(page.index("Oldest</td>"), page.index("Newest</td>"))
        page_desc = self.render(users)
        self.assertLess(page_desc.index("Newest</td>"), page_desc.index("Oldest</td>"))
        for text in ("Total registered customers", "New registrations today (ET)", "New registrations, last 7 days",
                     "Active paying subscribers", "Active free trials", "Registered without a subscription",
                     "Expired subscriptions", "Complimentary accounts", "Accounts requiring verification",
                     "Newest first", "Oldest first", "2026-12-03 09:00 AM EST", "2026-12-03 10:00 AM EST",
                     "Registered (ET)", "Subscription / trial start (ET)", "Expiration (ET)", "Google Play", "Monthly"):
            self.assertIn(text, page)
        self.assertIn("Not recorded", page)  # the account with no recorded dates is not given invented ones

    def test_country_summary_sorting_and_unknown(self):
        users = [
            store(email="a@gmail.com", name="Saudi", customer_country_code="SA", customer_country_source="revenuecat_last_seen"),
            account("b@gmail.com", name="Georgia customer", customer_country_code="GE", customer_country_source="revenuecat_last_seen"),
            account("c@gmail.com", name="No location", customer_country_code="US"),
            store(email="d@example.com", customer_country_code="SA", customer_country_source="revenuecat_last_seen"),
        ]
        with patch.object(vc, "country_names", return_value={"SA": "Saudi Arabia", "GE": "Georgia", "US": "United States"}):
            groups = vc.summarize_geography(users, NOW)
            self.assertEqual(sum(g["total"] for g in groups), 3)
            self.assertEqual(groups[-1]["country"], "Unknown")
            self.assertEqual(next(g for g in groups if g["country"] == "Saudi Arabia")[vc.PAID], 1)
            page = self.render(users, "customer_country_code", "asc")
            self.assertIn("Customer geography", page)
            self.assertIn("Country (approx.)", page)
            self.assertIn("<td>Saudi Arabia</td>", page)
            self.assertLess(page.index("Georgia customer</td>"), page.index("Saudi</td>"))
            self.assertLess(page.index("Saudi</td>"), page.index("No location</td>"))
            self.assertIn("2 of 3 genuine customers", page)

    def test_status_column_uses_the_required_labels(self):
        page = self.render([store(email="a@gmail.com"), account("b@gmail.com"), account("c@example.com")])
        for label in ("Paid", "Registered – No Subscription", "Test / reviewer"):
            self.assertIn(f"<td>{label}</td>", page)

    def test_sorting_by_status_and_dates_does_not_fail_with_missing_values(self):
        users = [store(email="a@gmail.com"), account("b@gmail.com")]
        for column in dashboard.VPN_CUSTOMER_COLUMNS:
            for direction in ("asc", "desc"):
                self.assertIn("customers", self.render(users, column, direction))


if __name__ == "__main__":
    unittest.main()
