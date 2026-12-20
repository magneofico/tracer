import gzip
import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from unittest import mock

from django.test import SimpleTestCase

from tester.engine import TracerError, send


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def _reply(self, status=200, body=b"", headers=None):
        self.send_response(status)
        for k, v in (headers or {}).items():
            self.send_header(k, v)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def do_GET(self):
        if self.path == "/json":
            self._reply(body=b'{"ok": true}', headers={"Content-Type": "application/json"})
        elif self.path == "/gzip":
            self._reply(body=gzip.compress(b"hello gzip"), headers={"Content-Encoding": "gzip", "Content-Type": "text/plain"})
        elif self.path == "/redirect":
            self._reply(302, headers={"Location": "/json"})
        elif self.path == "/loop":
            self._reply(302, headers={"Location": "/loop"})
        elif self.path == "/binary":
            self._reply(body=b"\x89PNG\x00\x01", headers={"Content-Type": "image/png"})
        elif self.path == "/headers":
            body = json.dumps(dict(self.headers)).encode()
            self._reply(body=body, headers={"Content-Type": "application/json"})
        elif self.path == "/big":
            self._reply(body=b"x" * 5000)
        else:
            self._reply(404, b"missing")

    do_HEAD = do_GET

    def do_POST(self):
        length = int(self.headers.get("Content-Length", 0))
        self._reply(201, self.rfile.read(length), {"Content-Type": self.headers.get("Content-Type", "")})


class EngineTests(SimpleTestCase):
    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        threading.Thread(target=cls.server.serve_forever, daemon=True).start()
        cls.base = f"http://127.0.0.1:{cls.server.server_address[1]}"

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        super().tearDownClass()

    def get(self, path, **kw):
        return send("GET", self.base + path, block_private=False, **kw)

    def test_json_response_with_timings(self):
        r = self.get("/json")
        self.assertEqual(r.status, 200)
        self.assertEqual(json.loads(r.body), {"ok": True})
        self.assertEqual(r.body_encoding, "text")
        for phase in ("dns", "connect", "tls", "wait", "download", "total"):
            self.assertGreaterEqual(r.timings[phase], 0)
        self.assertIsNone(r.tls)

    def test_post_body_and_headers(self):
        r = send("POST", self.base + "/echo", [("Content-Type", "application/json")], '{"a": 1}', block_private=False)
        self.assertEqual(r.status, 201)
        self.assertEqual(r.body, '{"a": 1}')
        self.assertEqual(r.content_type, "application/json")

    def test_default_headers_can_be_overridden(self):
        r = self.get("/headers", headers=[("User-Agent", "custom/1")])
        sent = json.loads(r.body)
        self.assertEqual(sent["User-Agent"], "custom/1")
        self.assertIn("Host", sent)

    def test_gzip_is_decoded(self):
        self.assertEqual(self.get("/gzip").body, "hello gzip")

    def test_binary_is_base64(self):
        self.assertEqual(self.get("/binary").body_encoding, "base64")

    def test_follows_redirects_and_records_hops(self):
        r = self.get("/redirect")
        self.assertEqual(r.status, 200)
        self.assertEqual(len(r.redirects), 1)
        self.assertEqual(r.redirects[0]["status"], 302)

    def test_can_skip_redirects(self):
        self.assertEqual(self.get("/redirect", follow_redirects=False).status, 302)

    def test_redirect_loop_stops(self):
        with self.assertRaises(TracerError) as ctx:
            self.get("/loop")
        self.assertEqual(ctx.exception.kind, "redirect")

    def test_head_has_no_body(self):
        r = send("HEAD", self.base + "/json", block_private=False)
        self.assertEqual((r.status, r.body), (200, ""))

    def test_large_body_is_truncated(self):
        r = self.get("/big", max_bytes=1000)
        self.assertTrue(r.truncated)
        self.assertEqual(r.size, 1000)

    def test_connection_refused(self):
        with self.assertRaises(TracerError) as ctx:
            send("GET", "http://127.0.0.1:1/", block_private=False, timeout=2)
        self.assertEqual(ctx.exception.kind, "connect")


class SafetyTests(SimpleTestCase):
    def assertBlocked(self, url):
        with self.assertRaises(TracerError) as ctx:
            send("GET", url, block_private=True, timeout=2)
        self.assertEqual(ctx.exception.kind, "blocked", url)

    def test_private_and_local_addresses_are_blocked(self):
        for url in (
            "http://127.0.0.1/",
            "http://localhost:8000/",
            "http://10.0.0.5/",
            "http://192.168.1.1/",
            "http://169.254.169.254/latest/meta-data/",
            "http://[::1]/",
            "http://[::ffff:127.0.0.1]/",
            "http://0.0.0.0/",
        ):
            self.assertBlocked(url)

    def test_only_http_schemes(self):
        for url in ("file:///etc/passwd", "ftp://example.com/", "gopher://x/"):
            with self.assertRaises(TracerError) as ctx:
                send("GET", url)
            self.assertEqual(ctx.exception.kind, "url")

    def test_unknown_method(self):
        with self.assertRaises(TracerError):
            send("TRACE", "http://example.com/")


class ResolveErrorTests(SimpleTestCase):
    def test_lookup_failures_become_dns_errors(self):
        # Lambda-style resolvers raise a plain OSError rather than gaierror
        for exc in (OSError(16, "Device or resource busy"), UnicodeError("label too long")):
            with mock.patch("tracerkit.engine.socket.getaddrinfo", side_effect=exc):
                with self.assertRaises(TracerError) as ctx:
                    send("GET", "https://nope.invalid/", block_private=True, timeout=2)
                self.assertEqual(ctx.exception.kind, "dns")
