import json
import unittest
from datetime import datetime, timezone
from io import BytesIO
from unittest.mock import patch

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


class RouteCastRevenueCatOverviewTests(unittest.TestCase):
    def test_routecast_uses_rc_routecast_env_vars(self):
        import revenuecat_view as view
        data = {"currency": "USD", "metrics": [{"id": "active_trials", "value": 2, "period": "P0D"}]}
        view.CACHE.clear()
        try:
            with patch.dict("os.environ", {"RC_ROUTECAST_PROJECT_ID": "projc6f046ee", "RC_ROUTECAST_API_KEY": "sk_test_only"}):
                with patch.object(view, "urlopen", return_value=BytesIO(json.dumps(data).encode())) as fetch:
                    page = view.render_revenuecat("routecast")
                    self.assertIn("Active trials", page)
                    self.assertNotIn("sk_test_only", page)
                    self.assertIn("/v2/projects/projc6f046ee/metrics/overview", fetch.call_args.args[0].full_url)
        finally:
            view.CACHE.clear()


if __name__ == "__main__":
    unittest.main()
