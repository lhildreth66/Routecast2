import isolation
import json
import unittest
from io import BytesIO
from unittest.mock import patch
import dashboard


class VPNCustomerDetailsTests(unittest.TestCase):
    def test_sort_dates_across_pages_and_display_details(self):
        users = [
            dict(name="Newest", email="new@example.invalid", created_at="2026-12-04T18:00:00Z",
                 email_verified=True, subscription_status="active", subscription_provider="manual",
                 subscription_plan="yearly", is_premium=True),
            dict(name="Oldest", email="old@example.invalid", created_at="2026-12-03T14:00:00Z",
                 email_verified=True, subscription_status="trialing", subscription_provider="google",
                 subscription_plan="monthly", trial_start="2026-12-03T15:00:00Z"),
        ]
        def fetch(request, timeout):
            return BytesIO(json.dumps({"total": 2, "users": users}).encode())
        with patch.object(dashboard, "urlopen", side_effect=fetch):
            page = dashboard.render_customers("test", 1, "created_at", "asc", "emergent-vpn").decode()
            self.assertLess(page.index("Oldest</td>"), page.index("Newest</td>"))
            self.assertIn("2026-12-03 09:00 AM EST", page)
            self.assertIn("2026-12-03 10:00 AM EST", page)
            self.assertIn("Complimentary", page)
            self.assertIn("Google / Android", page)
            self.assertIn("Monthly", page)
            self.assertIn("Newest first", page)
            self.assertIn("Oldest first", page)
            page = dashboard.render_customers("test", 1, "created_at", "desc", "emergent-vpn").decode()
            self.assertLess(page.index("Newest</td>"), page.index("Oldest</td>"))

    def test_status_does_not_claim_payment(self):
        self.assertEqual(dashboard.vpn_customer_status(dict(subscription_status="active", subscription_provider="google")), "Active (store)")
        self.assertEqual(dashboard.vpn_customer_status(dict(subscription_status="active", subscription_provider="google", subscription_environment="sandbox")), "Active (test)")
        self.assertEqual(dashboard.vpn_customer_status(dict(subscription_status="unknown", is_premium=False)), "No subscription")
        self.assertEqual(dashboard.vpn_customer_status(dict(subscription_status="unknown")), "Unknown")
        self.assertIsNone(dashboard.customer_start({}))
