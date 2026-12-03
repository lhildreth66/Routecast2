import isolation  # noqa: F401
import io
import unittest
from datetime import date
from decimal import Decimal
from unittest.mock import patch
from openpyxl import Workbook
import publishing_view as p
import dashboard

class PublishingTests(unittest.TestCase):
    def setUp(self):
        p.CACHE.clear()

    def test_order_csv_and_royalties(self):
        orders=b"Date,Title,ASIN,Marketplace,Paid Units,Free Units\n2026-01-03,Little Cozy Escapes,B012345678,Amazon.com,3,0\n"
        order=p.parse_report(orders,"orders.csv","orders","2026-01-01","2026-01-31")
        wb=Workbook()
        wb.active.title="Paperback Royalty"
        wb.active.append(["Royalty Date","Title","ASIN","Marketplace","Units Sold","Units Refunded","Net Units Sold","Currency","Royalty"])
        wb.active.append(["2026-01-03","Little Cozy Escapes","B012345678","Amazon.com",3,1,2,"USD",4.50])
        wb.active.append(["2026-01-04","Mighty Machines Coloring Book","B012345679","Amazon.co.uk",1,0,1,"GBP",2.25])
        raw=io.BytesIO()
        wb.save(raw)
        royalty=p.parse_report(raw.getvalue(),"royalty.xlsx","royalties","2026-01-01","2026-01-31")
        books,daily,markets,currency=p.kdp_summary({"orders":order,"royalties":royalty})
        self.assertEqual(books["B012345678"]["net"],2)
        self.assertEqual(daily["2026-01-03"],3)
        self.assertEqual(currency,{"USD":Decimal("4.5"),"GBP":Decimal("2.25")})
        self.assertIn("GBP",p.money(currency))

    def test_reject_wrong_headers_and_range(self):
        with self.assertRaises(ValueError):
            p.parse_report(b"a,b\n1,2","bad.csv","orders","2026-01-01","2026-01-31")
        data=b"Date,Title,ASIN,Marketplace,Paid Units,Free Units\n2026-02-03,Book,B012345678,Amazon.com,3,0"
        with self.assertRaises(ValueError):
            p.parse_report(data,"orders.csv","orders","2026-01-01","2026-01-31")

    def test_missing_sources_and_portfolio(self):
        with patch.object(p,"kdp_configured",return_value=False),patch.object(p,"configured_youtube",return_value=False):
            self.assertIn("Configure dedicated",p.render_kdp())
            self.assertIn("Connect YouTube",p.render_youtube())
            body=dashboard.render_portfolio()
            self.assertIn(b"Amazon KDP Publishing",body)
            self.assertIn(b"Boparoo Buddies",body)

    def youtube_responses(self):
        return [
            {"items":[{"id":"channel-test","snippet":{"title":"Boparoo Buddies"},"statistics":{"subscriberCount":"0","viewCount":"13","videoCount":"1"},"contentDetails":{"relatedPlaylists":{"uploads":"uploads-test"}}}]},
            {"items":[{"contentDetails":{"videoId":"SEXedd-UnO4"}}]},
            {"items":[{"id":"SEXedd-UnO4","snippet":{"title":"<Kids video>","channelId":"channel-test"},"statistics":{"viewCount":"13","likeCount":"1"}}]},
            {"rows":[[1,0,9,0,0,0,4]]},
            {"rows":[["2026-01-01",1,0]]},
            {"rows":[["SEXedd-UnO4",1,0,9,0,0,0,4]]}
        ]

    def test_youtube_reads_channel_and_recent_video(self):
        with patch.dict("os.environ",{"YOUTUBE_CLIENT_ID":"test","YOUTUBE_CLIENT_SECRET":"test","YOUTUBE_REFRESH_TOKEN":"test","YOUTUBE_CHANNEL_ID":"","YOUTUBE_MONETARY":"0"}),patch.object(p,"refresh_token",return_value="test"),patch.object(p,"api",side_effect=self.youtube_responses()) as api:
            result=p.render_youtube("30")
            self.assertIn("&lt;Kids video&gt;",result)
            self.assertIn("Lifetime views",result)
            self.assertIn("Current performance",result)
            self.assertIn("Historical analytics",result)
            self.assertIn("Lifetime channel views</small><strong>13</strong>",result)
            self.assertIn("Likes on listed recent videos</small><strong>1</strong>",result)
            self.assertIn("Published videos</small><strong>1</strong>",result)
            self.assertIn("Views</small><strong>1</strong>",result)
            self.assertIn("Shares</small><strong>4</strong>",result)
            self.assertIn("Period shares",result)
            self.assertIn("Current likes",result)
            self.assertEqual(p.youtube_report("30")["totals"]["shares"],4)
            self.assertIn("shares",api.call_args_list[3].args[2]["metrics"])
            self.assertEqual(api.call_count,6)
            p.render_youtube("30")
            self.assertEqual(api.call_count,6)

    def test_youtube_keeps_current_counts_when_history_unavailable(self):
        responses=self.youtube_responses()[:3]+[RuntimeError("summary"),RuntimeError("daily"),RuntimeError("videos")]
        with patch.dict("os.environ",{"YOUTUBE_CLIENT_ID":"test","YOUTUBE_CLIENT_SECRET":"test","YOUTUBE_REFRESH_TOKEN":"test","YOUTUBE_CHANNEL_ID":"","YOUTUBE_MONETARY":"0"}),patch.object(p,"refresh_token",return_value="test"),patch.object(p,"api",side_effect=responses):
            result=p.render_youtube("7")
            self.assertIn("Lifetime channel views</small><strong>13</strong>",result)
            self.assertIn("Shares</small><strong>—</strong>",result)
            self.assertIn("Some historical reports are unavailable",result)
            self.assertNotIn("YouTube reports unavailable",result)

    def test_youtube_rejects_wrong_channel_before_showing_current_counts(self):
        responses=self.youtube_responses()[:3]
        responses[2]["items"][0]["snippet"]["channelId"]="wrong-channel"
        with patch.dict("os.environ",{"YOUTUBE_CLIENT_ID":"test","YOUTUBE_CLIENT_SECRET":"test","YOUTUBE_REFRESH_TOKEN":"test","YOUTUBE_CHANNEL_ID":"","YOUTUBE_MONETARY":"0"}),patch.object(p,"refresh_token",return_value="test"),patch.object(p,"api",side_effect=responses) as api:
            result=p.render_youtube("30")
            self.assertIn("YouTube reports unavailable",result)
            self.assertNotIn("Lifetime channel views",result)
            self.assertEqual(api.call_count,3)

    def test_youtube_missing_like_count_is_not_zero(self):
        responses=self.youtube_responses()
        del responses[2]["items"][0]["statistics"]["likeCount"]
        with patch.dict("os.environ",{"YOUTUBE_CLIENT_ID":"test","YOUTUBE_CLIENT_SECRET":"test","YOUTUBE_REFRESH_TOKEN":"test","YOUTUBE_CHANNEL_ID":"","YOUTUBE_MONETARY":"0"}),patch.object(p,"refresh_token",return_value="test"),patch.object(p,"api",side_effect=responses):
            result=p.render_youtube("30")
            self.assertIn("Likes on listed recent videos</small><strong>—</strong>",result)

if __name__=="__main__":
    unittest.main()
