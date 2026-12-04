import unittest
from datetime import datetime, timezone

import routecast_customers as rc


class RouteCastCustomerTests(unittest.TestCase):
    def test_row_handles_missing_fields(self):
        row = rc.row_values({"email": "a@b.com", "created_at": "2025-01-01T17:00:00Z"})
        self.assertEqual(len(row), len(rc.COLUMNS))
        self.assertEqual(row[2], "2025-01-01 12:00 PM EST")
        self.assertEqual(row[4:], ("Inactive", "—", "—", "—", "—", "—", "—"))

    def test_apple_row(self):
        row = rc.row_values({
            "email": "a@b.com", "subscription_status": "trialing", "subscription_plan": "yearly",
            "subscription_provider": "apple", "subscription_auto_renew": True,
            "subscription_environment": "sandbox", "subscription_expiration": "2025-06-01T12:00:00Z"})
        self.assertEqual((row[4], row[5], row[6], row[9], row[10]), ("Trialing", "Annual", "Apple App Store", "On", "Sandbox"))

    def test_summary_separates_sandbox_and_providers(self):
        now = datetime(2025, 6, 10, 18, tzinfo=timezone.utc)
        users = [
            {"created_at": "2025-06-10T15:00:00Z", "subscription_status": "active", "subscription_provider": "apple"},
            {"created_at": "2025-06-09T15:00:00Z", "subscription_status": "trialing", "subscription_provider": "apple"},
            {"created_at": "2025-05-01T15:00:00Z", "subscription_status": "trialing", "subscription_provider": "apple",
             "subscription_environment": "sandbox"},
            {"created_at": "bad", "subscription_status": "canceling", "subscription_provider": "google"},
            {"subscription_status": "expired", "subscription_provider": "apple"},
            {"subscription_status": "active"},
        ]
        s = rc.summarize(users, now)
        self.assertEqual((s["total"], s["today"], s["last_7_days"]), (6, 1, 2))
        self.assertEqual((s["apple_paid"], s["apple_trial"], s["sandbox"]), (1, 1, 1))
        self.assertEqual((s["google"], s["canceling"], s["expired"], s["needs_verification"]), (1, 1, 1, 1))


if __name__ == "__main__":
    unittest.main()
