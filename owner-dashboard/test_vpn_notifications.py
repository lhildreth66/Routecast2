import isolation
import json
import os
import unittest
from datetime import date, datetime, timezone
from io import BytesIO
from unittest.mock import MagicMock, patch
import vpn_notifications as vn

BUCKET_ENV = {"PLAY_EARNINGS_URI": "gs://pubsite_prod_123/earnings"}
BACKEND_ENV = {"EMERGENT_CUSTOMERS_URL": "https://vpn.example.invalid/api/admin/customers", "EMERGENT_CUSTOMERS_KEY": "owner-key"}
CSV = ("Date,Package Name,Daily Device Installs,Daily User Installs\n"
       "2026-12-01,com.emergentvpn,5,4\n2026-12-02,com.emergentvpn,9,7\n2026-12-03,com.other.app,1,99\n")
# 7:00 AM and 9:00 AM Eastern on 2026-12-04, and 1:00 PM.
EARLY, MORNING, NOON = (datetime(2026, 12, 4, h, 0, tzinfo=timezone.utc) for h in (12, 14, 18))


class PlayInstallTests(unittest.TestCase):
    def test_parses_utf16_report_and_ignores_other_packages(self):
        self.assertEqual(vn.parse_play_installs(CSV.encode("utf-16")), (date(2026, 12, 2), 7))
        self.assertEqual(vn.parse_play_installs(CSV.encode("utf-8-sig")), (date(2026, 12, 2), 7))

    def test_unrecognized_columns_are_rejected(self):
        with self.assertRaises(ValueError):
            vn.parse_play_installs(b"Date,Other\n2026-12-01,1\n")

    def test_source_reports_the_data_date_of_the_latest_row(self):
        with patch.dict(os.environ, BUCKET_ENV):
            source = vn.play_source(NOON, fetch=lambda bucket, name: CSV.encode("utf-16"))
        self.assertEqual(source, {"data_date": "2026-12-02", "installs": 7})

    def test_falls_back_to_previous_month_and_never_invents_zero(self):
        names = []
        def fetch(bucket, name):
            names.append(name)
            return None
        with patch.dict(os.environ, BUCKET_ENV):
            source = vn.play_source(NOON, fetch=fetch)
        self.assertEqual([n.split("_")[2] for n in names], ["202612", "202611"])
        self.assertIsNone(source["installs"])
        self.assertIn("been published", source["note"])

    def test_failures_and_missing_configuration_are_unavailable_with_generic_notes(self):
        def broken(bucket, name):
            raise RuntimeError("secret bucket path")
        with patch.dict(os.environ, BUCKET_ENV):
            source = vn.play_source(NOON, fetch=broken)
        self.assertIsNone(source["installs"])
        self.assertNotIn("secret", source["note"])
        with patch.dict(os.environ, {}, clear=True):
            self.assertIsNone(vn.play_source(NOON)["installs"])


class AdsSourceTests(unittest.TestCase):
    def data(self, installs):
        return {"end": "2026-12-04", "products": {"emergent-vpn": {"2026-12-03": {"installs": installs}, "2026-12-04": {"installs": 99.0}}}}

    def test_uses_the_last_complete_day_not_the_partial_day(self):
        with patch.dict(os.environ, {"GOOGLE_ADS_CUSTOMER_ID": "485-881-0197"}):
            source = vn.ads_source(report=lambda customer: (self.data(2.5), ""))
        self.assertEqual((source["installs"], source["data_date"]), (2.5, "2026-12-03"))

    def test_unavailable_conversion_or_account_is_not_zero(self):
        with patch.dict(os.environ, {"GOOGLE_ADS_CUSTOMER_ID": "4858810197"}):
            self.assertIsNone(vn.ads_source(report=lambda c: (self.data(None), ""))["installs"])
            self.assertIn("busy", vn.ads_source(report=lambda c: (None, "busy"))["note"])
        with patch.dict(os.environ, {"GOOGLE_ADS_CUSTOMER_ID": "1"}):
            self.assertIn("not configured", vn.ads_source(report=lambda c: self.fail("must not query"))["note"])


class RunOnceTests(unittest.TestCase):
    def payload(self, play=7, ads=2.5):
        return lambda report_date, now: {"report_date": report_date.isoformat(), "google_play": {"installs": play}, "google_ads": {"installs": ads}}

    def run_once(self, now, sent, post, **kwargs):
        with patch.dict(os.environ, BACKEND_ENV):
            return vn.run_once(now, sent, build=kwargs.get("build", self.payload()), post=post)

    def test_sends_yesterday_eastern_once_to_the_summary_endpoint(self):
        post, sent = MagicMock(return_value={"queued": True}), set()
        self.run_once(MORNING, sent, post)
        self.run_once(NOON, sent, post)
        post.assert_called_once()
        url, key, payload = post.call_args.args
        self.assertEqual((url, key, payload["report_date"]), ("https://vpn.example.invalid/api/admin/android-download-summary", "owner-key", "2026-12-03"))

    def test_waits_for_the_morning_window(self):
        post = MagicMock()
        self.assertIsNone(self.run_once(EARLY, set(), post))
        post.assert_not_called()

    def test_failed_post_is_retried_not_recorded_as_sent(self):
        sent = set()
        with self.assertRaises(OSError):
            self.run_once(MORNING, sent, MagicMock(side_effect=OSError("down")))
        self.assertEqual(sent, set())

    def test_holds_back_when_both_sources_are_unavailable_until_noon(self):
        post, build = MagicMock(), self.payload(play=None, ads=None)
        self.assertIsNone(self.run_once(MORNING, set(), post, build=build))
        post.assert_not_called()
        self.run_once(NOON, set(), post, build=build)
        post.assert_called_once()

    def test_one_available_source_is_enough_to_send(self):
        post = MagicMock()
        self.run_once(MORNING, set(), post, build=self.payload(play=None, ads=1.0))
        post.assert_called_once()

    def test_does_nothing_without_backend_configuration(self):
        post = MagicMock()
        with patch.dict(os.environ, {}, clear=True):
            self.assertIsNone(vn.run_once(NOON, set(), build=self.payload(), post=post))
        post.assert_not_called()

    def test_scheduler_is_off_unless_explicitly_enabled(self):
        with patch.dict(os.environ, BACKEND_ENV), patch("threading.Thread") as thread:
            self.assertIsNone(vn.start())
        thread.assert_not_called()


class PostTests(unittest.TestCase):
    def test_posts_json_with_owner_key(self):
        seen = {}
        def opener(request, timeout):
            seen["request"] = request
            return BytesIO(b'{"queued": true}')
        result = vn.post_summary("https://x.example.invalid/a", "k", {"report_date": "2026-12-03"}, opener=opener)
        request = seen["request"]
        self.assertEqual((result, request.get_method(), request.get_header("X-admin-key")), ({"queued": True}, "POST", "k"))
        self.assertEqual(json.loads(request.data), {"report_date": "2026-12-03"})


if __name__ == "__main__":
    unittest.main()
