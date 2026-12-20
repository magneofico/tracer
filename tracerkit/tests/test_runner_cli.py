import io
import json
import os
import tempfile
import threading
from contextlib import redirect_stderr, redirect_stdout
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from unittest import TestCase, mock

from tracerkit import cli
from tracerkit.collection import build, write


class Api(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def reply(self, status, payload, headers=()):
        body = json.dumps(payload).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        for k, v in headers:
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self):
        length = int(self.headers.get("Content-Length") or 0)
        data = json.loads(self.rfile.read(length) or b"{}")
        if self.path == "/login":
            if data.get("password") == "pw":
                return self.reply(200, {"token": "t-123"}, [("X-Session", "s-9")])
            return self.reply(401, {"detail": "bad password"})
        if self.path == "/echo":
            return self.reply(200, {"body": data, "ct": self.headers.get("Content-Type")})
        self.reply(404, {})

    def do_GET(self):
        if self.path == "/me":
            if self.headers.get("Authorization") == "Bearer t-123":
                return self.reply(200, {"user": "neo", "session": self.headers.get("X-Session")})
            return self.reply(401, {"detail": "no token"})
        if self.path.startswith("/key"):
            return self.reply(200, {"path": self.path, "key": self.headers.get("X-Key")})
        self.reply(404, {"detail": "nope"})


class RunnerCliTests(TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server = ThreadingHTTPServer(("127.0.0.1", 0), Api)
        cls.base = f"http://127.0.0.1:{cls.server.server_port}"
        threading.Thread(target=cls.server.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()

    def collection(self, extra=None):
        files = {
            "tracer.yaml": "name: Local\n",
            "environments/local.yaml": f"baseUrl: {self.base}\npassword: ''\n",
            "auth/1-login.yaml": (
                "seq: 1\nname: Log in\nmethod: POST\nurl: '{{baseUrl}}/login'\n"
                "body:\n  json: {password: '{{password}}'}\n"
                "tests: ['status == 200', '$.token exists']\n"
                "capture:\n  token: $.token\n  session: header x-session\n"
            ),
            "auth/2-me.yaml": (
                "seq: 2\nname: Me\nurl: '{{baseUrl}}/me'\nheaders:\n  X-Session: '{{session}}'\n"
                "auth:\n  bearer: '{{token}}'\ntests: ['$.user == neo', '$.session == s-9']\n"
            ),
        }
        files.update(extra or {})
        tmp = tempfile.mkdtemp()
        write(files, tmp)
        return tmp

    def cli(self, *argv, env=None):
        out, err = io.StringIO(), io.StringIO()
        with mock.patch.dict(os.environ, env or {}, clear=False), redirect_stdout(out), redirect_stderr(err):
            code = cli.main(list(argv))
        return code, out.getvalue(), err.getvalue()

    def test_chained_run_passes_with_os_env_secret(self):
        path = self.collection()
        code, out, _ = self.cli("run", path, "-e", "local", "--no-color", env={"password": "pw", "GITHUB_ACTIONS": ""})
        self.assertEqual(code, 0, out)
        self.assertIn("2 passed", out)
        self.assertIn("→ saved {{token}}", out)

    def test_failures_exit_1_and_write_reports(self):
        path = self.collection()
        junit, report = Path(path) / "out" / "r.xml", Path(path) / "out" / "r.json"
        code, out, _ = self.cli("run", path, "-e", "local", "--var", "password=wrong", "--no-color",
                                "--junit", str(junit), "--json", str(report), env={"GITHUB_ACTIONS": ""})
        self.assertEqual(code, 1)
        self.assertIn("✗ status == 200", out)
        self.assertRegex(out, r"unknown variable .*\{\{token\}\}")   # the chain broke, and it says why
        data = json.loads(report.read_text())
        self.assertFalse(data["ok"])
        self.assertEqual(data["results"][0]["file"], "auth/1-login.yaml")
        self.assertIn('<failure message="status == 200 (got 401)', junit.read_text())

    def test_bail_skips_the_rest(self):
        path = self.collection()
        code, out, _ = self.cli("run", path, "-e", "local", "--bail", "--no-color", "--var", "password=no", env={"GITHUB_ACTIONS": ""})
        self.assertEqual(code, 1)
        self.assertIn("skipped", out)

    def test_github_annotations_point_at_files(self):
        path = self.collection()
        summary = Path(path) / "summary.md"
        code, out, _ = self.cli("run", path, "-e", "local", "--no-color", "--var", "password=no",
                                env={"GITHUB_ACTIONS": "true", "GITHUB_STEP_SUMMARY": str(summary)})
        self.assertEqual(code, 1)
        self.assertIn("::error file=", out)
        self.assertIn("1-login.yaml", out)
        self.assertIn("| ❌ |", summary.read_text())

    def test_filters_apikey_query_and_dynamic_vars(self):
        path = self.collection({
            "misc/key.yaml": (
                "name: Key\nurl: '{{baseUrl}}/key'\nauth:\n  apikey: {key: api_key, value: 'a b', in: query}\n"
                "headers:\n  X-Key: '{{$uuid}}'\ntests: ['$.path contains api_key=a%20b', '$.key matches ^[0-9a-f-]{36}$']\n"
            ),
        })
        code, out, _ = self.cli("run", path, "-e", "local", "--folder", "misc", "--no-color", env={"GITHUB_ACTIONS": ""})
        self.assertEqual(code, 0, out)
        self.assertIn("1 request", out)
        code, _, err = self.cli("run", path, "--grep", "nothing-matches", "--no-color")
        self.assertEqual(code, 2)

    def test_usage_errors_exit_2(self):
        path = self.collection()
        self.assertEqual(self.cli("run", path, "-e", "missing")[0], 2)
        self.assertEqual(self.cli("run", "/no/such/folder")[0], 2)
        bad = self.collection({"bad.yaml": "url: /x\ntests: ['status is 200']\n"})
        code, _, err = self.cli("run", bad)
        self.assertEqual(code, 2)
        self.assertIn("bad.yaml", err)

    def test_send_and_init_and_ls(self):
        code, out, err = self.cli("send", "POST", f"{self.base}/echo", "--json", '{"a": 1}', "--no-color")
        self.assertEqual(code, 0)
        self.assertEqual(json.loads(out)["ct"], "application/json")
        self.assertIn("Total", err)
        code, _, _ = self.cli("send", f"{self.base}/nothing", "-q", "--no-color")
        self.assertEqual(code, 1)

        tmp = Path(tempfile.mkdtemp()) / "api"
        code, out, _ = self.cli("init", str(tmp), "--base-url", self.base, "--no-color")
        self.assertEqual(code, 0)
        col = build({p.relative_to(tmp).as_posix(): p.read_text() for p in tmp.rglob("*.yaml")})
        self.assertEqual(len(col.requests), 4)
        self.assertEqual(col.environments["local"]["baseUrl"], self.base)
        self.assertEqual(self.cli("init", str(tmp))[0], 2)  # not empty
        code, out, _ = self.cli("ls", str(tmp), "--no-color")
        self.assertIn("saves {{token}}", out)
