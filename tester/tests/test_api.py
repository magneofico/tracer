from unittest import mock

from django.test import SimpleTestCase, override_settings
from rest_framework.test import APIClient

from tester.engine import Result


def fake_result(**kw):
    base = dict(
        status=200, reason="OK", http_version="HTTP/1.1", url="https://example.com/", headers=[["A", "1"]],
        body="{}", body_encoding="text", size=2, truncated=False, content_type="application/json",
        timings={"dns": 1, "connect": 1, "tls": 1, "wait": 1, "download": 1, "total": 5},
        remote_address="93.184.216.34:443", tls=None,
    )
    base.update(kw)
    return Result(**base)


class SendViewTests(SimpleTestCase):
    def setUp(self):
        self.client = APIClient()

    def post(self, data):
        return self.client.post("/api/send/", data, format="json")

    @mock.patch("tester.views.send", return_value=fake_result())
    def test_success_shape(self, send):
        r = self.post({"method": "GET", "url": "https://example.com/", "headers": [["X-A", "1"]]})
        self.assertEqual(r.status_code, 200)
        self.assertTrue(r.data["ok"])
        self.assertEqual(r.data["status"], 200)
        args, kwargs = send.call_args
        self.assertEqual(args[:3], ("GET", "https://example.com/", [["X-A", "1"]]))

    @override_settings(TRACER_MAX_TIMEOUT=5)
    @mock.patch("tester.views.send", return_value=fake_result())
    def test_timeout_is_capped(self, send):
        self.post({"method": "GET", "url": "https://example.com/", "timeout": 60})
        self.assertEqual(send.call_args.kwargs["timeout"], 5)

    @override_settings(TRACER_BLOCK_PRIVATE=True)
    def test_blocked_target_is_reported(self):
        r = self.post({"method": "GET", "url": "http://127.0.0.1:8000/"})
        self.assertEqual(r.status_code, 200)
        self.assertFalse(r.data["ok"])
        self.assertEqual(r.data["error"]["kind"], "blocked")

    def test_validation(self):
        self.assertEqual(self.post({"method": "BREW", "url": "https://x"}).status_code, 400)
        self.assertEqual(self.post({"method": "GET"}).status_code, 400)
        self.assertEqual(self.post({"method": "GET", "url": "https://x", "headers": [["only-one"]]}).status_code, 400)

    @override_settings(TRACER_RATE_LIMIT_PER_MINUTE=2)
    @mock.patch("tester.views.send", return_value=fake_result())
    def test_rate_limit(self, send):
        from django.core.cache import cache
        cache.clear()
        codes = [self.post({"method": "GET", "url": "https://example.com/"}).status_code for _ in range(3)]
        self.assertEqual(codes, [200, 200, 429])


class DemoApiTests(SimpleTestCase):
    def setUp(self):
        self.client = APIClient()

    def test_users_list_and_filters(self):
        self.assertEqual(self.client.get("/demo/users/").data["count"], 8)
        self.assertEqual(self.client.get("/demo/users/?role=admin").data["count"], 2)
        self.assertEqual(self.client.get("/demo/users/?q=grace").data["data"][0]["id"], 3)

    def test_user_create_validates(self):
        ok = self.client.post("/demo/users/", {"name": "Neo", "email": "neo@example.com"}, format="json")
        self.assertEqual(ok.status_code, 201)
        self.assertEqual(ok.data["role"], "viewer")
        bad = self.client.post("/demo/users/", {"name": "Neo", "email": "nope"}, format="json")
        self.assertEqual(bad.status_code, 400)

    def test_user_detail(self):
        self.assertEqual(self.client.get("/demo/users/1/").data["name"], "Ada Lovelace")
        self.assertEqual(self.client.get("/demo/users/99/").status_code, 404)
        self.assertEqual(self.client.patch("/demo/users/1/", {"role": "viewer"}, format="json").data["role"], "viewer")
        self.assertEqual(self.client.delete("/demo/users/1/").status_code, 204)

    def test_echo(self):
        r = self.client.post("/demo/echo/?a=1", {"x": 1}, format="json", HTTP_X_TEST="yes")
        self.assertEqual(r.data["method"], "POST")
        self.assertEqual(r.data["body"], {"x": 1})
        self.assertEqual(r.data["headers"]["X-Test"], "yes")

    def test_status_and_secure(self):
        self.assertEqual(self.client.get("/demo/status/418/").status_code, 418)
        self.assertEqual(self.client.get("/demo/status/99/").status_code, 400)
        self.assertEqual(self.client.get("/demo/secure/").status_code, 401)
        self.assertEqual(self.client.get("/demo/secure/", HTTP_AUTHORIZATION="Bearer demo-token").status_code, 200)

    def test_delay(self):
        self.assertEqual(self.client.get("/demo/delay/10/").data["delayed_ms"], 10)


class AppPageTests(SimpleTestCase):
    def test_app_renders(self):
        r = self.client.get("/")
        self.assertEqual(r.status_code, 200)
        self.assertContains(r, "Tracer")
