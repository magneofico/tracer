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



class ArchitecturePageTests(SimpleTestCase):
    def test_architecture_renders(self):
        r = self.client.get("/architecture/")
        self.assertEqual(r.status_code, 200)
        self.assertContains(r, "How Tracer works")
        self.assertContains(r, "tester/js/arch.js")


class ParseViewTests(SimpleTestCase):
    def setUp(self):
        self.client = APIClient()

    def parse(self, text):
        return self.client.post("/api/parse/", {"text": text}, format="json")

    def test_json(self):
        r = self.parse('{"openapi": "3.0.0", "paths": {}}')
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.data["format"], "json")
        self.assertEqual(r.data["data"]["openapi"], "3.0.0")

    def test_yaml_with_dates(self):
        r = self.parse("openapi: 3.0.0\ninfo:\n  title: Pets\n  date: 2024-01-02\npaths: {}\n")
        self.assertEqual(r.data["format"], "yaml")
        self.assertEqual(r.data["data"]["info"]["title"], "Pets")
        self.assertEqual(r.data["data"]["info"]["date"], "2024-01-02")

    def test_unsafe_yaml_is_rejected(self):
        r = self.parse("!!python/object/apply:os.system ['echo hi']")
        self.assertEqual(r.status_code, 400)

    def test_yaml_anchors_are_allowed(self):
        r = self.parse("base: &b {type: string}\nname: *b\nemail: *b\n")
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.data["data"]["email"], {"type": "string"})

    def test_alias_bomb_is_rejected(self):
        lines = ['a0: &a0 ["x","x","x","x","x","x","x","x","x"]']
        for i in range(1, 10):
            refs = ",".join([f"*a{i - 1}"] * 9)
            lines.append(f"a{i}: &a{i} [{refs}]")
        r = self.parse("\n".join(lines))  # 9^10 nodes once expanded
        self.assertEqual(r.status_code, 400)

    def test_recursive_yaml_is_rejected(self):
        self.assertEqual(self.parse("a: &a [*a]").status_code, 400)

    def test_bad_input(self):
        self.assertEqual(self.parse("just words").status_code, 400)
        self.assertEqual(self.client.post("/api/parse/", {}, format="json").status_code, 400)
        self.assertEqual(self.parse("key: [unclosed").status_code, 400)


class DemoLoginTests(SimpleTestCase):
    def test_login(self):
        client = APIClient()
        ok = client.post("/demo/login/", {"username": "neo", "password": "tracer"}, format="json")
        self.assertEqual(ok.status_code, 200)
        self.assertEqual(ok.data["access_token"], "demo-token")
        bad = client.post("/demo/login/", {"username": "neo", "password": "x"}, format="json")
        self.assertEqual(bad.status_code, 401)


class CollectionEndpointTests(SimpleTestCase):
    def setUp(self):
        self.client = APIClient()

    def test_import_folder_files(self):
        files = {
            "api/tracer.yaml": "name: Shop\nfolders: [users, auth]\n",
            "api/environments/local.yaml": "baseUrl: http://localhost:8000\n",
            "api/auth/login.yaml": "method: POST\nurl: '{{baseUrl}}/login'\ncapture: {token: $.token}\n",
            "api/users/list.yaml": "url: '{{baseUrl}}/users'\ntests: ['status == 200']\n",
        }
        r = self.client.post("/api/collection/import/", {"files": files}, format="json")
        self.assertEqual(r.status_code, 200, r.data)
        self.assertEqual(r.data["name"], "Shop")
        self.assertEqual([x["folder"] for x in r.data["requests"]], ["users", "auth"])  # tracer.yaml order
        self.assertEqual(r.data["requests"][0]["file"], "users/list.yaml")
        self.assertEqual(r.data["environments"], [{"name": "local", "vars": [{"k": "baseUrl", "v": "http://localhost:8000", "on": True}]}])

    def test_export_then_import_zip(self):
        import base64

        saved = [{"name": "Ping", "folder": "health", "method": "GET", "url": "{{baseUrl}}/ping",
                  "headers": [], "params": [], "body": {"type": "none"}, "auth": {"type": "none"},
                  "tests": [{"subject": "status", "prop": "", "op": "eq", "value": "200"}], "captures": [],
                  "settings": {"mode": "server", "follow": True}}]
        r = self.client.post("/api/collection/export/", {"name": "My API", "requests": saved,
                                                        "environments": {"prod": {"baseUrl": "https://x", "token": "secret"}}},
                             format="json")
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r["Content-Type"], "application/zip")
        self.assertIn('filename="my-api.zip"', r["Content-Disposition"])
        back = self.client.post("/api/collection/import/", {"zip": base64.b64encode(r.content).decode()}, format="json")
        self.assertEqual(back.status_code, 200, back.data)
        self.assertEqual(back.data["requests"][0]["name"], "Ping")
        self.assertEqual(back.data["requests"][0]["tests"], saved[0]["tests"])
        env = back.data["environments"][0]
        self.assertEqual({v["k"]: v["v"] for v in env["vars"]}, {"baseUrl": "https://x", "token": ""})  # secret redacted

    def test_oversized_zip_is_refused(self):
        import base64
        import io
        import zipfile

        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
            zf.writestr("big.yaml", "url: /x\n# " + "a" * (6 * 1024 * 1024))  # compresses to a few KB
        r = self.client.post("/api/collection/import/", {"zip": base64.b64encode(buf.getvalue()).decode()}, format="json")
        self.assertEqual(r.status_code, 400)
        self.assertIn("5 MB", r.data["detail"])

    def test_bad_input(self):
        post = lambda body: self.client.post("/api/collection/import/", body, format="json")  # noqa: E731
        self.assertEqual(post({}).status_code, 400)
        self.assertEqual(post({"zip": "not base64!"}).status_code, 400)
        self.assertEqual(post({"zip": "aGVsbG8="}).status_code, 400)  # "hello" is not a zip
        r = post({"files": {"a.yaml": "url: /x\ntests: ['status is 200']\n"}})
        self.assertEqual(r.status_code, 400)
        self.assertIn("a.yaml", r.data["detail"])
        self.assertEqual(self.client.post("/api/collection/export/", {"requests": []}, format="json").status_code, 400)
        self.assertEqual(self.client.post("/api/collection/export/", {"requests": [{"name": "x", "headers": [1]}]},
                                          format="json").status_code, 400)
