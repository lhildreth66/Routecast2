"""Regression tests for the authenticated realtime map; no GA credentials required."""
import unittest
from datetime import datetime, timezone
from unittest.mock import patch

import live_map


class LiveMapTests(unittest.TestCase):
    def setUp(self):
        self.index = {
            ("US", "okeechobee"): [(27.2439, -80.8298, "FL")],
            ("DE", "berlin"): [(52.52, 13.405, "16")],
            ("US", "springfield"): [(39.78, -89.65, "IL"), (42.10, -72.59, "MA")],
        }
        self.time = datetime(2026, 12, 3, 23, 30, tzinfo=timezone.utc)

    def render(self, rows, total, view="locations", truncated=False):
        return live_map.render_live_map((rows, total, self.time, truncated),
                                        view=view, index=self.index).decode()

    def test_realtime_maps_use_separate_property_cache(self):
        from time import monotonic
        existing = ([], 8, self.time, False)
        loopwick = ([], 0, self.time, False)
        with patch.object(live_map, "property_id", side_effect=lambda product: {
                "hildreth-technology": "12345", "loopwick": "67890"}[product]) as prop:
            with patch.object(live_map, "CACHE", {
                    "12345": (monotonic(), existing), "67890": (monotonic(), loopwick)}):
                self.assertEqual(live_map.realtime_locations(), existing)
                self.assertEqual(live_map.realtime_locations("loopwick"), loopwick)
                self.assertIsNone(live_map.realtime_locations("other"))
            self.assertEqual([call.args[0] for call in prop.call_args_list],
                             ["hildreth-technology", "loopwick"])

    def test_florida_marker_uses_city_coordinates_not_country_fill(self):
        x, y, region = live_map.city_point("US", "Okeechobee", self.index)
        self.assertAlmostEqual(x, 198.3404)
        self.assertAlmostEqual(y, 115.5122)
        self.assertEqual(region, "FL")
        page = self.render([("US", "United States", "123", "Okeechobee", 1)], 1)
        self.assertIn('translate(198.3404 115.5122)', page)
        self.assertIn('Okeechobee, FL, United States', page)
        self.assertIn('<strong class="total">1</strong>', page)
        self.assertIn('class="marker"', page)
        self.assertNotIn('fill="#124b86"', page)
        self.assertNotIn('viewBox="0.0000 0.0000 720.0000 292.0000"', page)

    def test_multiple_countries_and_distinct_total(self):
        rows = [("US", "United States", "123", "Okeechobee", 2),
                ("DE", "Germany", "456", "Berlin", 2)]
        page = self.render(rows, 3, view="world")
        self.assertEqual(page.count('class="marker"'), 2)
        self.assertIn('Berlin, Germany', page)
        self.assertIn('<strong class="total">3</strong>', page)
        self.assertIn('viewBox="0.0000 0.0000 720.0000 292.0000"', page)

    def test_unknown_and_ambiguous_cities_are_not_guessed(self):
        rows = [("US", "United States", "1", "Springfield", 1),
                ("US", "United States", "(not set)", "(not set)", 1)]
        page = self.render(rows, 2)
        self.assertNotIn('class="marker"', page)
        self.assertIn('Springfield, United States', page)
        self.assertIn('City unavailable, United States', page)
        self.assertEqual(page.count('Not mapped'), 2)

    def test_escaping_and_unavailable_total(self):
        page = self.render([("US", "United States", "1", "<script>", 1)], None)
        self.assertIn('&lt;script&gt;', page)
        self.assertNotIn('<script>', page)
        self.assertIn('<strong class="total">Unavailable</strong>', page)

    def test_empty_vs_failed(self):
        page = self.render([], 0)
        self.assertIn('No active visitors reported', page)
        self.assertIn('<strong class="total">0</strong>', page)
        failed = live_map.render_live_map(None).decode()
        self.assertIn('temporarily unavailable', failed)
        self.assertNotIn('class="total"', failed)

    def test_lookup_failure_does_not_hide_active_users(self):
        rows = [("US", "United States", "1", "Okeechobee", 1)]
        with patch.object(live_map, "city_index", side_effect=RuntimeError("offline")):
            page = live_map.render_live_map((rows, 1, self.time, False)).decode()
        self.assertIn('City lookup is temporarily unavailable', page)
        self.assertIn('<strong class="total">1</strong>', page)
        self.assertIn('Okeechobee, United States', page)

    def test_truncation_is_disclosed(self):
        self.assertIn('limited to 300 rows', self.render([], 10, truncated=True))

    def test_auto_view_fits_contiguous_us_for_florida(self):
        rows = [("US", "United States", "1", "Okeechobee", 1)]
        page = self.render(rows, 1, view="auto")
        self.assertIn('viewBox="96.0000 54.0000 150.0000 80.0000"', page)
        self.assertIn('United States</a>', page)
        self.assertIn('Zoom out</a>', page)
        self.assertIn('Zoom in</a>', page)
        self.assertIn('preserveAspectRatio="xMidYMid meet"', page)
        x, y, w, h = live_map.viewport([(198, 115)], "lower48")
        # California, Maine and Florida must be visible together.
        for px, py in [(114, 94), (224, 76), (198, 115)]:
            self.assertTrue(x <= px <= x + w and y <= py <= y + h)

    def test_full_us_view_includes_hawaii_and_alaska(self):
        x, y, w, h = live_map.viewport([], "us")
        for px, py in [(48, 130), (58, 42), (198, 115)]:
            self.assertTrue(x <= px <= x + w and y <= py <= y + h)

    def test_auto_uses_world_for_international_visitors(self):
        rows = [("US", "United States", "1", "Okeechobee", 1),
                ("DE", "Germany", "2", "Berlin", 1)]
        self.assertIn('viewBox="0.0000 0.0000 720.0000 292.0000"',
                      self.render(rows, 2, view="auto"))

    def test_zoom_controls_change_viewport_and_are_bounded(self):
        points = [(198, 115)]
        base = live_map.viewport(points, "lower48")
        self.assertGreater(live_map.viewport(points, "lower48", -1)[2], base[2])
        self.assertLess(live_map.viewport(points, "lower48", 1)[2], base[2])
        self.assertEqual(live_map.zoom_level("invalid"), 0)
        self.assertEqual(live_map.zoom_level("10000"), 4)
        self.assertEqual(live_map.zoom_level("-10000"), -4)
        rows = [("US", "United States", "1", "Okeechobee", 1)]
        page = live_map.render_live_map((rows, 1, self.time, False), view="us",
                                       index=self.index, zoom=-1).decode()
        self.assertIn('?view=us&amp;zoom=-2', page)
        self.assertIn('?view=us&amp;zoom=0', page)

    def test_real_offline_dataset_has_florida_city(self):
        point = live_map.city_point("US", "Okeechobee", live_map.city_index())
        self.assertIsNotNone(point)
        x, y, region = point
        self.assertEqual(region, "FL")
        self.assertAlmostEqual(x, 198.34, delta=1)
        self.assertAlmostEqual(y, 115.51, delta=1)


if __name__ == "__main__":
    unittest.main()
