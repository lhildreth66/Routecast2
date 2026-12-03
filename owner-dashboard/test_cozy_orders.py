import isolation  # noqa: F401
import base64
import hashlib
import hmac
import json
import threading
import unittest
from datetime import datetime, timezone
from http.server import ThreadingHTTPServer
from urllib.parse import urlencode
from urllib.request import Request, urlopen
from urllib.error import HTTPError
from unittest.mock import patch, MagicMock
import cozy_orders as c
import dashboard


ENV = {c.URI:"mongodb://example.invalid",c.KEY:"mock-payhip-key",c.TOKEN:"x"*40}
NOW = datetime(2026,12,3,12,tzinfo=timezone.utc)


def event(kind="paid"):
    return {"id":"order123","type":kind,"currency":"USD","price":1999,
            "date":int(NOW.timestamp()),"date_refunded":int(NOW.timestamp()),
            "amount_refunded":1000,"items":[{"product_key":c.PRODUCT_KEY,"quantity":"1"}],
            "email":"private@example.invalid","ip_address":"127.0.0.1",
            "signature":hashlib.sha256(ENV[c.KEY].encode()).hexdigest()}


class CozyTests(unittest.TestCase):
    def test_normalize_and_data_minimization(self):
        row=c.normalize(event(),NOW)
        self.assertEqual(row["_id"],"paid:order123")
        self.assertEqual(row["price"],1999)
        self.assertEqual(row["quantity"],1)
        self.assertFalse(row["seen"])
        self.assertFalse({"email","ip_address","signature"} & set(row))
        refund=c.normalize(event("refunded"),NOW)
        self.assertEqual(refund["refund"],1000)
        self.assertNotEqual(refund["_id"],row["_id"])
        self.assertTrue(refund["seen"])
        payload=event()
        payload["items"].append({"product_key":"other","quantity":"1"})
        self.assertIsNone(c.normalize(payload,NOW)["price"])
        payload["items"]=[{"product_key":"other","quantity":"1"}]
        self.assertIsNone(c.normalize(payload,NOW))

    def test_free_and_invalid(self):
        p=event()
        p["price"]=0
        self.assertTrue(c.normalize(p,NOW)["seen"])
        self.assertFalse(c.normalize(p,NOW)["charged"])
        p["price"]=True
        with self.assertRaises(ValueError):
            c.normalize(p,NOW)
        p=event()
        p["id"]={"$ne":None}
        with self.assertRaises(ValueError):
            c.normalize(p,NOW)

    def test_idempotent_storage(self):
        mock=MagicMock()
        coll=mock.return_value.__enter__.return_value
        row=c.normalize(event(),NOW)
        with patch.object(c,"collection",mock):
            c.save_event(row)
            c.save_event(row)
        self.assertEqual(coll.update_one.call_count,2)
        coll.update_one.assert_called_with({"_id":"paid:order123"},{"$setOnInsert":row},upsert=True)

    def test_render(self):
        with patch.dict("os.environ",ENV), patch.object(c,"summary",return_value={
                "total":1,"unread":1,"refunds":0,"gross":[{"_id":"USD","amount":1999}],
                "rows":[c.normalize(event(),NOW)]}), patch.object(c,"unread_count",return_value=1):
            page=dashboard.render_portfolio("cozy-willow-press",csrf="test")
            self.assertIn(b"New book orders: 1",page)
            self.assertIn(b"USD 19.99",page)
            self.assertIn(b"Mark seen",page)
            self.assertIn(b"Buy PDF clicks",page)
            self.assertNotIn(b"private@example.invalid",page)
            self.assertIn(b"New book orders: 1",dashboard.render_portfolio())
            self.assertNotIn(b"New book orders",dashboard.render_portfolio("emergent-vpn"))

    def test_disabled_does_not_read(self):
        with patch.dict("os.environ",{},clear=True), patch.object(c,"collection") as coll:
            self.assertIn("not connected",c.render_orders())
            self.assertEqual(c.alert_panel(),"")
            coll.assert_not_called()

    def test_http_webhook_and_owner_ack(self):
        password="test-password"
        auth="Basic "+base64.b64encode(("owner:"+password).encode()).decode()
        csrf=hmac.new(password.encode(),b"cozy-order-seen-v1","sha256").hexdigest()
        server=ThreadingHTTPServer(("127.0.0.1",0),dashboard.handler("",password))
        thread=threading.Thread(target=server.serve_forever,daemon=True)
        thread.start()
        base="http://127.0.0.1:"+str(server.server_port)
        hook=base+c.HOOK_PATH+ENV[c.TOKEN]
        try:
            with patch.dict("os.environ",ENV), patch.object(c,"save_event") as save, patch.object(c,"mark_seen") as seen, patch.object(c,"unread_count",return_value=1):
                def post(url,payload):
                    return urlopen(Request(url,data=json.dumps(payload).encode(),
                        headers={"Content-Type":"application/json"}),timeout=3)
                p=event()
                with self.assertRaises(HTTPError) as err:
                    post(base+c.HOOK_PATH+"bad",p)
                self.assertEqual(err.exception.code,404)
                p["signature"]="bad"
                with self.assertRaises(HTTPError) as err:
                    post(hook,p)
                self.assertEqual(err.exception.code,403)
                save.assert_not_called()
                valid = event()
                valid["date"] = int(datetime.now(timezone.utc).timestamp())
                with post(hook,valid) as response:
                    self.assertEqual(response.status,200)
                save.assert_called_once()
                with self.assertRaises(HTTPError) as err:
                    urlopen(base+"/internal/cozy-order-alert",timeout=3)
                self.assertEqual(err.exception.code,401)
                with urlopen(Request(base+"/internal/cozy-order-alert",headers={"Authorization":auth}),timeout=3) as response:
                    self.assertIn(b"New book orders: 1",response.read())
                    self.assertEqual(response.headers["Cache-Control"],"no-store")
                path=base+c.ORDER_PATH+"/orders/seen"
                body=urlencode({"csrf":csrf,"id":"paid:order123"}).encode()
                with self.assertRaises(HTTPError) as err:
                    urlopen(Request(path,data=body),timeout=3)
                self.assertEqual(err.exception.code,401)
                with self.assertRaises(HTTPError) as err:
                    urlopen(Request(path,data=urlencode({"csrf":"bad","id":"paid:order123"}).encode(),headers={"Authorization":auth}),timeout=3)
                self.assertEqual(err.exception.code,403)
                seen.assert_not_called()
                # Don't follow the 303 into a real DB/GA4 call.
                from urllib.request import build_opener, HTTPRedirectHandler
                class NoRedirect(HTTPRedirectHandler):
                    def redirect_request(self,*args,**kwargs):
                        return None
                with self.assertRaises(HTTPError) as err:
                    build_opener(NoRedirect()).open(Request(path,data=body,headers={"Authorization":auth}),timeout=3)
                self.assertEqual(err.exception.code,303)
                seen.assert_called_once_with("paid:order123")
        finally:
            server.shutdown()
            server.server_close()
            thread.join(timeout=3)
