from unittest import TestCase

from tracerkit import checks
from tracerkit.collection import CollectionError, blank_request, build, dump, load, request_to_doc, write


def req(**fields):
    r = blank_request()
    r.update(fields)
    return r


class CheckSyntaxTests(TestCase):
    def test_parse_and_format_round_trip(self):
        for expr in [
            "status == 200", "time < 1500", "size > 10", "body contains ok", "header content-type contains json",
            "$.data[0].id exists", "$.role == editor", "$.email matches ^[^@]+@example\\.com$", "$.count != 0",
            'body contains "  padded "',
        ]:
            self.assertEqual(checks.format(checks.parse(expr)), expr)

    def test_parse_shapes(self):
        self.assertEqual(checks.parse("status == 200"), {"subject": "status", "prop": "", "op": "eq", "value": "200"})
        self.assertEqual(checks.parse("json data.id exists")["prop"], "$.data.id")
        self.assertEqual(checks.parse("header X-Id == a b c")["value"], "a b c")

    def test_bad_checks_explain_themselves(self):
        for bad in ["status is 200", "status ==", "colour == red"]:
            with self.assertRaises(checks.CheckSyntaxError):
                checks.parse(bad)

    def test_run_matches_browser_rules(self):
        res = checks.Response(status=200, total_ms=12.4, size=50, body='{"a":1}', headers=[("Content-Type", "application/json")],
                              json={"a": 1, "n": None, "ok": True, "tags": ["x", 2], "o": {"k": 1}}, is_json=True)

        def ok(expr):
            return checks.run(checks.parse(expr), res)[0]

        self.assertTrue(ok("status == 200"))
        self.assertTrue(ok("time < 13"))
        self.assertTrue(ok("$.a == 1"))
        self.assertTrue(ok("$.n exists"))          # null still exists
        self.assertTrue(ok("$.n == null"))
        self.assertTrue(ok("$.ok == true"))
        self.assertTrue(ok("$.tags contains 2"))
        self.assertTrue(ok('$.o == {"k":1}'))
        self.assertTrue(ok("header content-type contains json"))
        self.assertFalse(ok("$.missing exists"))
        self.assertFalse(ok("$.a == one"))
        self.assertEqual(checks.run(checks.parse("$.a matches ("), res), (False, "Invalid regex"))


class CollectionTests(TestCase):
    def files(self):
        return {
            "api/tracer.yaml": "name: Shop API\nversion: 1\n",
            "api/environments/local.yaml": "baseUrl: http://localhost:8000\ntoken: ''\n",
            "api/auth/log-in.yaml": (
                "name: Log in\nseq: 1\nmethod: post\nurl: '{{baseUrl}}/login'\n"
                "body:\n  json: {user: neo}\ntests: ['status == 200']\ncapture:\n  token: $.token\n"
            ),
            "api/auth/me.yaml": "seq: 2\nurl: '{{baseUrl}}/me'\nauth:\n  bearer: '{{token}}'\n",
            "api/orders/list.yaml": "url: '{{baseUrl}}/orders'\nparams:\n  limit: 10\nheaders:\n  Accept: application/json\n",
            "api/root.yaml": "name: Health\nurl: '{{baseUrl}}/health'\n",
            "api/notes.txt": "ignored",
        }

    def test_build_reads_folders_order_and_envs(self):
        col = build(self.files())
        self.assertEqual(col.name, "Shop API")
        self.assertEqual([r["name"] for r in col.requests], ["Health", "Log in", "me", "list"])
        self.assertEqual([r["folder"] for r in col.requests], ["", "auth", "auth", "orders"])
        self.assertEqual(col.environments, {"local": {"baseUrl": "http://localhost:8000", "token": ""}})
        login = col.requests[1]
        self.assertEqual(login["method"], "POST")
        self.assertEqual(login["body"]["type"], "json")
        self.assertEqual(login["captures"], [{"var": "token", "from": "json", "path": "$.token", "on": True}])
        self.assertEqual(col.requests[3]["url"], "{{baseUrl}}/orders?limit=10")
        self.assertEqual(col.requests[3]["params"], [{"k": "limit", "v": "10", "on": True}])

    def test_round_trip_through_files(self):
        original = [
            req(name="Log in", folder="auth", method="POST", url="{{baseUrl}}/login?x=1",
                params=[{"k": "x", "v": "1", "on": True}, {"k": "debug", "v": "1", "on": False}],
                headers=[{"k": "Accept", "v": "application/json", "on": True}, {"k": "X-Off", "v": "1", "on": False}],
                body={**blank_request()["body"], "type": "json", "json": '{"user": "{{name}}"}'},
                tests=[checks.parse("status == 200")],
                captures=[{"var": "token", "from": "header", "path": "x-token", "on": True}]),
            req(name="Who", folder="auth", url="/me", auth={**blank_request()["auth"], "type": "basic", "username": "a", "password": "b"},
                settings={"mode": "browser", "follow": False}),
            req(name="Query", folder="Pets / pets", method="POST", url="https://g.example/",
                body={**blank_request()["body"], "type": "graphql", "graphql": {"query": "{ a }\n", "variables": '{"n": 1}'}}),
        ]
        files = dump("Round trip", original, {"local": {"baseUrl": "http://x", "apiToken": "s3cret"}})
        self.assertIn("auth/log-in.yaml", files)
        self.assertIn("Pets/pets/query.yaml", files)
        self.assertIn("apiToken: ''", files["environments/local.yaml"])  # secrets left empty
        col = build(files)
        self.assertEqual(len(col.requests), 3)
        for a, b in zip(original, col.requests):
            for key in ("name", "folder", "method", "url", "params", "headers", "auth", "tests", "captures", "settings"):
                self.assertEqual(a[key], b[key], key)
        self.assertEqual(col.requests[0]["body"]["json"], '{\n  "user": "{{name}}"\n}')
        self.assertEqual(col.requests[2]["body"]["graphql"]["query"], "{ a }\n")

    def test_unquoted_variables_in_json_survive(self):
        r = req(url="/x", method="POST", body={**blank_request()["body"], "type": "json", "json": '{"id": {{id}}}'})
        doc = request_to_doc(r)
        self.assertEqual(doc["body"], {"json": '{"id": {{id}}}'})

    def test_helpful_errors(self):
        cases = {
            "a.yaml": "method: GET\n",                                  # no url
            "b.yaml": "url: /x\nmethd: GET\n",                          # typo
            "c.yaml": "url: /x\ntests: ['status is 200']\n",            # bad check
            "d.yaml": "url: /x\nmethod: FETCH\n",                       # bad method
            "e.yaml": "url: /x\nbody: {json: {}, text: hi}\n",          # two bodies
            "f.yaml": "a: &a [*a]\n",                                   # recursive YAML
        }
        for name, text in cases.items():
            with self.assertRaises(CollectionError) as ctx:
                build({name: text})
            self.assertIn(name, str(ctx.exception))
        with self.assertRaises(CollectionError) as ctx:
            build({"b.yaml": cases["b.yaml"]})
        self.assertIn("did you mean 'method'?", str(ctx.exception))

    def test_load_and_write_on_disk(self):
        import tempfile
        from pathlib import Path

        with tempfile.TemporaryDirectory() as tmp:
            write({"tracer.yaml": "name: Disk\n", "a/one.yaml": "url: /1\n", ".hidden/x.yaml": "url: /h\n"}, tmp)
            col = load(tmp)
            self.assertEqual([r["source"] for r in col.requests], ["a/one.yaml"])
            single = load(Path(tmp) / "a" / "one.yaml")
            self.assertEqual(len(single.requests), 1)
            with self.assertRaises(CollectionError):
                write({"../escape.yaml": "x"}, tmp)
