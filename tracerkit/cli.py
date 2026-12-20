"""
tracer: run API collections from the terminal and in CI.

  tracer init api-tests                 start a collection (it works right away against the demo API)
  tracer run api-tests -e demo          run it; exit code 1 if anything fails
  tracer run api-tests --junit out.xml  also write a JUnit report for CI
  tracer send https://api.github.com    one request, with a timing breakdown
  tracer ls api-tests                   list the requests in a collection
"""
from __future__ import annotations

import argparse
import json
import os
import re
import sys
from pathlib import Path

from . import __version__, report
from .collection import Collection, CollectionError, load, safe_yaml, write
from .engine import METHODS, TracerError, send
from .runner import RequestError, Resolver

EXIT_OK, EXIT_FAILED, EXIT_USAGE = 0, 1, 2


def _err(msg: str) -> int:
    print(f"tracer: {msg}", file=sys.stderr)
    return EXIT_USAGE


def _kv(values, what: str) -> dict:
    out = {}
    for item in values or []:
        if "=" not in item:
            raise SystemExit(_err(f"{what} {item!r} should look like name=value"))
        k, v = item.split("=", 1)
        out[k.strip()] = v
    return out


def load_env_file(path: str) -> None:
    """KEY=value lines (with optional 'export' and quotes) into os.environ, without overriding what's set."""
    try:
        lines = Path(path).read_text(encoding="utf-8").splitlines()
    except OSError as exc:
        raise SystemExit(_err(f"can't read {path}: {exc.strerror}"))
    for line in lines:
        m = re.match(r"^\s*(?:export\s+)?([A-Za-z_][\w.-]*)\s*=\s*(.*?)\s*$", line)
        if not m or line.lstrip().startswith("#"):
            continue
        key, value = m.groups()
        if len(value) >= 2 and value[0] == value[-1] and value[0] in "'\"":
            value = value[1:-1]
        os.environ.setdefault(key, value)


def pick_env(col: Collection, name: str | None):
    """-e NAME from environments/, or -e path/to/file.yaml. With no -e and exactly one environment, use it."""
    if not name:
        if len(col.environments) == 1:
            (only, values), = col.environments.items()
            return only, values
        return "", {}
    if name in col.environments:
        return name, col.environments[name]
    path = Path(name)
    if path.suffix in (".yaml", ".yml") and path.is_file():
        values = safe_yaml(path.read_text(encoding="utf-8"), str(path)) or {}
        if not isinstance(values, dict):
            raise SystemExit(_err(f"{path}: an environment should map names to values"))
        return path.stem, {str(k): "" if v is None else str(v) for k, v in values.items()}
    known = ", ".join(sorted(col.environments)) or "none (add files to environments/)"
    raise SystemExit(_err(f"no environment {name!r}. Available: {known}"))


def select(col: Collection, folders, grep) -> list:
    requests = col.requests
    if folders:
        wanted = [f.strip().strip("/").replace("/", " / ").lower() for f in folders]
        wanted = [re.sub(r"\s*/\s*", " / ", w) for w in wanted]
        requests = [r for r in requests if any(
            r["folder"].lower() == w or r["folder"].lower().startswith(w + " / ") for w in wanted)]
    if grep:
        rx = re.compile(grep, re.I)
        requests = [r for r in requests if rx.search(r["name"]) or rx.search(r.get("source", ""))]
    return requests


# ---------------------------------------------------------------- commands
def cmd_run(a) -> int:
    from .runner import run

    if a.env_file:
        load_env_file(a.env_file)
    try:
        col = load(a.path)
    except CollectionError as exc:
        return _err(str(exc))
    env_name, env_vars = pick_env(col, a.env)
    requests = select(col, a.folder, a.grep)
    if not requests:
        return _err("no requests match --folder / --grep")

    pretty = report.Pretty(sys.stdout, color=a.color, verbose=a.verbose)
    pretty.start(col, env_name, requests)
    result = run(col, requests, env_name=env_name, env_vars=env_vars, overrides=_kv(a.var, "--var"),
                 timeout=a.timeout, delay_ms=a.delay, bail=a.bail, block_private=a.block_private,
                 on_result=pretty.result)
    pretty.summary(result)

    if a.junit:
        Path(a.junit).parent.mkdir(parents=True, exist_ok=True)
        Path(a.junit).write_bytes(report.to_junit(result))
    if a.json:
        Path(a.json).parent.mkdir(parents=True, exist_ok=True)
        Path(a.json).write_text(json.dumps(report.to_json(result), indent=2), encoding="utf-8")
    if os.environ.get("GITHUB_ACTIONS") == "true":
        report.github(result, col.root)
    return EXIT_OK if result.ok else EXIT_FAILED


def cmd_ls(a) -> int:
    try:
        col = load(a.path)
    except CollectionError as exc:
        return _err(str(exc))
    s = report.Style(report.use_color(sys.stdout, a.color))
    print(f"{s.bold(col.name)}  {s.dim(str(len(col.requests)) + ' requests')}")
    folder = None
    for r in col.requests:
        if r["folder"] != folder:
            folder = r["folder"]
            if folder:
                print(s.dim(folder))
        extras = []
        if r["tests"]:
            extras.append(f"{len(r['tests'])} check{'s' * (len(r['tests']) != 1)}")
        if r["captures"]:
            extras.append("saves " + ", ".join("{{" + c["var"] + "}}" for c in r["captures"]))
        method = s(report.METHOD_COLOR.get(r["method"], "37"), r["method"].ljust(6))
        print(f"  {method} {r['name']}  {s.dim(r.get('source', ''))}  {s.dim(' · '.join(extras))}")
    if col.environments:
        print(s.dim("environments: " + ", ".join(sorted(col.environments))))
    return EXIT_OK


def cmd_send(a) -> int:
    args = list(a.args)
    method = "GET"
    if args and args[0].upper() in METHODS:
        method = args.pop(0).upper()
    if len(args) != 1:
        return _err("usage: tracer send [METHOD] URL [-H 'Name: value'] [-d DATA | --json DATA]")
    data = a.json if a.json is not None else a.data
    if data and data.startswith("@"):
        try:
            data = Path(data[1:]).read_text(encoding="utf-8")
        except OSError as exc:
            return _err(f"can't read {data[1:]}: {exc.strerror}")
    if data is not None and method == "GET" and not (a.args and a.args[0].upper() == "GET"):
        method = "POST"  # like curl -d

    env_vars = {}
    if a.env:
        try:
            env_vars = pick_env(load(a.collection), a.env)[1]
        except CollectionError as exc:
            return _err(str(exc))
    resolver = Resolver([_kv(a.var, "--var"), env_vars])
    missing: set = set()
    url = resolver.sub(args[0], missing)
    headers = []
    for h in a.header or []:
        if ":" not in h:
            return _err(f"header {h!r} should look like 'Name: value'")
        k, v = h.split(":", 1)
        headers.append((resolver.sub(k.strip(), missing), resolver.sub(v.strip(), missing)))
    body = resolver.sub(data, missing) if data is not None else None
    if missing:
        return _err("unknown variable " + ", ".join("{{" + m + "}}" for m in sorted(missing)))
    if not re.match(r"^[a-z][a-z0-9+.-]*://", url, re.I):
        url = ("http://" if re.match(r"^(localhost|127\.|0\.0\.0\.0|\[::1\])", url, re.I) else "https://") + url
    if a.json is not None and not any(k.lower() == "content-type" for k, _ in headers):
        headers.append(("Content-Type", "application/json"))

    s = report.Style(report.use_color(sys.stdout, a.color))
    try:
        res = send(method, url, headers, body, timeout=a.timeout, follow_redirects=not a.no_follow,
                   block_private=a.block_private, max_bytes=50 * 1024 * 1024)
    except (TracerError, RequestError) as exc:
        print(f"{s.bad('✗')} {getattr(exc, 'kind', 'error')}: {getattr(exc, 'message', str(exc))}", file=sys.stderr)
        return EXIT_FAILED

    if not a.quiet:
        where = f" · {res.remote_address}" if res.remote_address else ""
        print(f"{s.bold(res.http_version)} {report.status_text(s, res.status)} {res.reason} · "
              f"{report.ms(res.timings['total'])} · {res.size:,} B{where}", file=sys.stderr)
        for hop in res.redirects:
            print(s.dim(f"  ↪ {hop['status']} {hop['url']}"), file=sys.stderr)
        print("\n".join(report.waterfall(s, res.timings)), file=sys.stderr)
        if res.tls:
            t = res.tls
            days = t.get("days_left")
            when = "" if days is None else (s.bad if days < 14 else s.warn if days < 30 else s.ok)(f"{days} days left")
            print(s.dim(f"  TLS {t.get('version', '')} · {t.get('subject', '')} · {t.get('issuer', '')} · ") + when, file=sys.stderr)
        if a.include:
            for k, v in res.headers:
                print(f"  {s('36', k)}: {v}", file=sys.stderr)
        print(file=sys.stderr)
    if res.body_encoding != "text":
        print(s.dim(f"(binary body, {res.size:,} bytes)"), file=sys.stderr)
    else:
        text = res.body
        if "json" in (res.content_type or "") or text.lstrip()[:1] in ("{", "["):
            try:
                text = json.dumps(json.loads(text), indent=2, ensure_ascii=False)
            except ValueError:
                pass
        print(text)
    return EXIT_OK if res.status < 400 else EXIT_FAILED


INIT_FILES = {
    "tracer.yaml": """\
# A Tracer collection: one request per .yaml file, folders are folders.
# Run it:   tracer run {dir} -e demo        (or -e local against your own server)
name: {name}
version: 1
""",
    "environments/demo.yaml": "baseUrl: https://tracer-http.vercel.app\n",
    "environments/local.yaml": "baseUrl: http://localhost:8000\n",
    "auth/log-in.yaml": """\
name: Log in
seq: 1
method: POST
url: "{{baseUrl}}/demo/login/"
body:
  json:
    username: neo
    password: tracer
tests:
  - status == 200
  - $.access_token exists
capture:
  token: $.access_token       # every request after this one can use {{token}}
""",
    "auth/who-am-i.yaml": """\
name: Bearer-protected route
seq: 2
method: GET
url: "{{baseUrl}}/demo/secure/"
auth:
  bearer: "{{token}}"
tests:
  - status == 200
  - $.scopes contains users:read
""",
    "users/list-admins.yaml": """\
name: List admin users
seq: 1
method: GET
url: "{{baseUrl}}/demo/users/?role=admin&limit=10"
tests:
  - status == 200
  - $.count > 0
  - time < 2000
""",
    "users/create-user.yaml": """\
name: Create a user
seq: 2
method: POST
url: "{{baseUrl}}/demo/users/"
headers:
  X-Request-ID: "{{$uuid}}"
body:
  json:
    name: Neo Senyahan
    email: neo@example.com
    role: editor
tests:
  - status == 201
  - $.role == editor
capture:
  userId: $.id
""",
}

WORKFLOW = """\
# .github/workflows/api.yml
name: API tests
on: [push, pull_request]
jobs:
  api:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-python@v5
        with: {{ python-version: "3.12" }}
      - run: pip install git+https://github.com/magneofico/tracer
      - run: tracer run {dir} -e demo --junit reports/api.xml
"""


def cmd_init(a) -> int:
    target = Path(a.dir)
    if target.exists() and any(target.iterdir()) and not a.force:
        return _err(f"{target} isn't empty (use --force to add the starter files anyway)")
    name = a.name or target.resolve().name.replace("-", " ").title()
    files = {k: v.replace("{dir}", a.dir).replace("{name}", name) for k, v in INIT_FILES.items()}
    if a.base_url:
        files["environments/local.yaml"] = f"baseUrl: {a.base_url}\n"
    write(files, target)
    s = report.Style(report.use_color(sys.stdout, a.color))
    print(f"{s.ok('✓')} created {s.bold(str(target))} with {len(files) - 3} requests and 2 environments\n")
    print(f"  tracer run {a.dir} -e demo      {s.dim('# runs against the hosted demo API')}")
    print(f"  tracer ls {a.dir}\n")
    print(s.dim("To run it on every push, add this workflow:\n"))
    print(s.dim(WORKFLOW.replace("{dir}", a.dir).replace("{{", "{").replace("}}", "}")))
    return EXIT_OK


# ---------------------------------------------------------------- argument parsing
def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(prog="tracer", description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--version", action="version", version=f"tracer {__version__}")
    sub = p.add_subparsers(dest="command", metavar="command")

    def color_flags(sp):
        g = sp.add_mutually_exclusive_group()
        g.add_argument("--color", dest="color", action="store_true", default=None, help="force coloured output")
        g.add_argument("--no-color", dest="color", action="store_false", help="plain output (NO_COLOR works too)")

    r = sub.add_parser("run", help="run a collection (exit code 1 if anything fails)")
    r.add_argument("path", nargs="?", default=".", help="collection folder or a single request file (default: .)")
    r.add_argument("-e", "--env", help="environment name from environments/, or a path to a .yaml file")
    r.add_argument("--var", action="append", metavar="NAME=VALUE", help="set a variable (repeatable)")
    r.add_argument("--env-file", metavar="FILE", help="load KEY=value lines (a .env file) as fallback variables")
    r.add_argument("--folder", action="append", help="only run this folder, e.g. --folder users (repeatable)")
    r.add_argument("--grep", metavar="REGEX", help="only run requests whose name or file matches")
    r.add_argument("--bail", action="store_true", help="stop at the first failure")
    r.add_argument("--timeout", type=float, default=30.0, metavar="SECONDS", help="per request (default 30)")
    r.add_argument("--delay", type=int, default=0, metavar="MS", help="pause between requests")
    r.add_argument("--junit", metavar="FILE", help="write a JUnit XML report")
    r.add_argument("--json", metavar="FILE", help="write a JSON report")
    r.add_argument("--block-private", action="store_true", help="refuse private and loopback addresses")
    r.add_argument("-v", "--verbose", action="store_true", help="show every check, not only failures")
    color_flags(r)
    r.set_defaults(func=cmd_run)

    s = sub.add_parser("send", help="send one request and show its timing")
    s.add_argument("args", nargs="+", metavar="[METHOD] URL")
    s.add_argument("-H", "--header", action="append", help="'Name: value' (repeatable)")
    body = s.add_mutually_exclusive_group()
    body.add_argument("-d", "--data", help="request body, or @file")
    body.add_argument("--json", help="JSON body (sets Content-Type), or @file")
    s.add_argument("-e", "--env", help="use variables from this environment of the collection at --collection")
    s.add_argument("--collection", default=".", help="where to look for environments (default: .)")
    s.add_argument("--var", action="append", metavar="NAME=VALUE")
    s.add_argument("-i", "--include", action="store_true", help="print response headers")
    s.add_argument("-q", "--quiet", action="store_true", help="print only the body")
    s.add_argument("--no-follow", action="store_true", help="don't follow redirects")
    s.add_argument("--timeout", type=float, default=30.0)
    s.add_argument("--block-private", action="store_true")
    color_flags(s)
    s.set_defaults(func=cmd_send)

    i = sub.add_parser("init", help="create a starter collection")
    i.add_argument("dir", nargs="?", default="api-tests")
    i.add_argument("--name", help="collection name")
    i.add_argument("--base-url", help="baseUrl for the local environment")
    i.add_argument("--force", action="store_true")
    color_flags(i)
    i.set_defaults(func=cmd_init)

    ls = sub.add_parser("ls", help="list the requests in a collection")
    ls.add_argument("path", nargs="?", default=".")
    color_flags(ls)
    ls.set_defaults(func=cmd_ls)
    return p


def main(argv=None) -> int:
    parser = build_parser()
    a = parser.parse_args(argv)
    if not getattr(a, "func", None):
        parser.print_help()
        return EXIT_USAGE
    try:
        return a.func(a)
    except KeyboardInterrupt:
        return 130
    except SystemExit as exc:
        return exc.code if isinstance(exc.code, int) else EXIT_USAGE


if __name__ == "__main__":
    sys.exit(main())
