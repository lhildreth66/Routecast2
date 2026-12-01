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
            self.assertIn(b"Booparoo Buddies",body)

    def test_youtube_reads_channel_and_recent_video(self):
        responses=[
            {"items":[{"id":"channel-test","snippet":{"title":"Kids channel"},"statistics":{"subscriberCount":"12"},"contentDetails":{"relatedPlaylists":{"uploads":"uploads-test"}}}]},
            {"rows":[[8,12,60,2,1,0]]},
            {"rows":[["2026-01-01",8,12]]},
            {"rows":[]},
            {"items":[{"contentDetails":{"videoId":"SEXedd-UnO4"}}]},
            {"items":[{"id":"SEXedd-UnO4","snippet":{"title":"<Kids video>","channelId":"channel-test"},"statistics":{"viewCount":"9"}}]}
        ]
        with patch.dict("os.environ",{"YOUTUBE_CLIENT_ID":"test","YOUTUBE_CLIENT_SECRET":"test","YOUTUBE_REFRESH_TOKEN":"test"}),patch.object(p,"refresh_token",return_value="test"),patch.object(p,"api",side_effect=responses) as api:
            result=p.render_youtube("30")
            self.assertIn("&lt;Kids video&gt;",result)
            self.assertIn("Lifetime views",result)
            self.assertEqual(api.call_count,6)
            p.render_youtube("30")
            self.assertEqual(api.call_count,6)

if __name__=="__main__":
    unittest.main()
