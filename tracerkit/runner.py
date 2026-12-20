"""
Run a collection: resolve variables, send each request with the engine, run its checks,
and pass captured values on to the requests after it.

Variables resolve in this order:
  1. values captured earlier in the run
  2. --var name=value on the command line
  3. the chosen environment file
  4. the process environment (so CI secrets never have to be written down)
  5. dynamic values: {{$uuid}}, {{$timestamp}}, {{$isoTimestamp}}, {{$randomInt}}
"""
from __future__ import annotations

import base64
import json
import os
import random
import re
import time
import uuid
from dataclasses import dataclass, field
from datetime import datetime, timezone
from urllib.parse import quote

from . import checks
from .engine import TracerError, send
from .jsonpath import PathError, normalize, query

VAR = re.compile(r"\{\{\s*([\w.$-]+)\s*\}\}")
_ENCODE = "-_.!~*'()"  # what encodeURIComponent leaves alone


def dynamic(name: str):
    if name == "$uuid":
        return str(uuid.uuid4())
    if name == "$timestamp":
        return str(int(time.time()))
    if name == "$isoTimestamp":
        return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")
    if name == "$randomInt":
        return str(random.randint(0, 1000))
    return None


class Resolver:
    def __init__(self, layers: list[dict], use_os_env: bool = True):
        self.layers = layers  # first match wins
        self.use_os_env = use_os_env

    def lookup(self, name: str):
        if name.startswith("$"):
            return dynamic(name)
        for layer in self.layers:
            if name in layer and layer[name] != "":
                return layer[name]
        if self.use_os_env and name in os.environ:
            return os.environ[name]
        for layer in self.layers:
            if name in layer:
                return layer[name]
        return None

    def sub(self, text, missing: set) -> str:
        def rep(m):
            value = self.lookup(m.group(1))
            if value is None:
                missing.add(m.group(1))
                return m.group(0)
            return str(value)
        return VAR.sub(rep, "" if text is None else str(text))


class RequestError(Exception):
    pass


def resolve(r: dict, resolver: Resolver) -> dict:
    """The request as it will go out: variables filled in, auth and body applied (mirrors resolve() in main.js)."""
    missing: set = set()
    sub = lambda s: resolver.sub(s, missing)  # noqa: E731

    url = sub(r["url"]).strip()
    if url and not re.match(r"^[a-z][a-z0-9+.-]*://", url, re.I):
        url = ("http://" if re.match(r"^(localhost|127\.|0\.0\.0\.0|\[::1\])", url, re.I) else "https://") + url
    headers = [(sub(h["k"]).strip(), sub(h.get("v", ""))) for h in r["headers"] if h.get("on") is not False and h["k"].strip()]
    has = lambda name: any(k.lower() == name for k, _ in headers)  # noqa: E731

    a = r["auth"]
    if a["type"] == "bearer" and a.get("token") and not has("authorization"):
        headers.append(("Authorization", f"Bearer {sub(a['token'])}"))
    elif a["type"] == "basic" and (a.get("username") or a.get("password")) and not has("authorization"):
        raw = f"{sub(a.get('username'))}:{sub(a.get('password'))}".encode()
        headers.append(("Authorization", f"Basic {base64.b64encode(raw).decode()}"))
    elif a["type"] == "apikey" and a.get("key"):
        if a.get("in") == "query":
            url += ("&" if "?" in url else "?") + f"{quote(sub(a['key']), safe=_ENCODE)}={quote(sub(a.get('value')), safe=_ENCODE)}"
        else:
            headers.append((sub(a["key"]), sub(a.get("value"))))

    body = ""
    b = r["body"]
    if b["type"] == "json" and b.get("json", "").strip():
        body = sub(b["json"])
        if not has("content-type"):
            headers.append(("Content-Type", "application/json"))
    elif b["type"] == "form":
        body = "&".join(
            f"{quote(sub(f['k']), safe=_ENCODE)}={quote(sub(f.get('v')), safe=_ENCODE)}"
            for f in b.get("form", []) if f.get("on") is not False and f.get("k")
        )
        if body and not has("content-type"):
            headers.append(("Content-Type", "application/x-www-form-urlencoded"))
    elif b["type"] == "text" and b.get("text"):
        body = sub(b["text"])
        if not has("content-type"):
            headers.append(("Content-Type", "text/plain"))
    elif b["type"] == "graphql" and b.get("graphql", {}).get("query", "").strip():
        g = b["graphql"]
        variables = {}
        if (g.get("variables") or "").strip():
            try:
                variables = json.loads(sub(g["variables"]))
            except ValueError as exc:
                raise RequestError(f"GraphQL variables are not valid JSON: {exc}") from None
        body = json.dumps({"query": sub(g["query"]), "variables": variables})
        if not has("content-type"):
            headers.append(("Content-Type", "application/json"))
    if r["method"] == "HEAD":
        body = ""
    return {"method": r["method"], "url": url.replace(" ", "%20"), "headers": headers, "body": body, "missing": sorted(missing)}


def to_response(res) -> checks.Response:
    text = res.body if res.body_encoding == "text" else ""
    out = checks.Response(status=res.status, total_ms=res.timings["total"], size=res.size, body=text, headers=res.headers)
    if text and ("json" in (res.content_type or "").lower() or text.lstrip()[:1] in ("{", "[")):
        try:
            out.json = json.loads(text)
            out.is_json = True
        except ValueError:
            pass
    return out


def capture_value(c: dict, res: checks.Response):
    """Return the captured text, or None when the response doesn't have it."""
    if c.get("from") == "status":
        return str(res.status)
    if c.get("from") == "header":
        name = c.get("path", "").strip().lower()
        return next((v for k, v in res.headers if k.lower() == name), None)
    if not res.is_json:
        return None
    try:
        found, value, _ = query(res.json, normalize(c.get("path")))
    except PathError:
        return None
    if not found:
        return None
    return value if isinstance(value, str) else json.dumps(value, separators=(",", ":"), ensure_ascii=False)


@dataclass
class CheckResult:
    expr: str
    passed: bool
    detail: str


@dataclass
class RequestResult:
    name: str
    folder: str
    source: str
    method: str
    url: str = ""
    status: int | None = None
    reason: str = ""
    total_ms: float = 0.0
    size: int = 0
    timings: dict = field(default_factory=dict)
    checks: list = field(default_factory=list)
    captured: dict = field(default_factory=dict)
    error: str = ""
    error_kind: str = ""
    body: str = ""
    content_type: str = ""
    skipped: bool = False

    @property
    def passed(self) -> bool:
        if self.skipped or self.error or self.status is None:
            return False
        if self.checks:
            return all(c.passed for c in self.checks)
        return self.status < 400


@dataclass
class RunResult:
    name: str
    environment: str
    results: list = field(default_factory=list)
    duration_ms: float = 0.0

    @property
    def ran(self):
        return [r for r in self.results if not r.skipped]

    @property
    def failed(self):
        return [r for r in self.ran if not r.passed]

    @property
    def ok(self) -> bool:
        return bool(self.ran) and not self.failed


def run(collection, requests=None, *, env_name="", env_vars=None, overrides=None, timeout=30.0, delay_ms=0,
        bail=False, block_private=False, max_bytes=50 * 1024 * 1024, on_start=None, on_result=None) -> RunResult:
    requests = collection.requests if requests is None else requests
    captured: dict = {}
    resolver = Resolver([captured, dict(overrides or {}), dict(env_vars or {})])
    out = RunResult(name=collection.name, environment=env_name)
    t0 = time.perf_counter()
    stop = False
    for i, r in enumerate(requests):
        rr = RequestResult(name=r["name"], folder=r.get("folder", ""), source=r.get("source", ""), method=r["method"])
        if stop:
            rr.skipped = True
            out.results.append(rr)
            continue
        if on_start:
            on_start(r, i, len(requests))
        try:
            req = resolve(r, resolver)
            rr.url = req["url"]
            if req["missing"]:
                raise RequestError(
                    f"unknown variable {', '.join('{{' + m + '}}' for m in req['missing'])}: add it to the environment, "
                    "pass --var name=value, or set it as an environment variable"
                )
            res = send(req["method"], req["url"], req["headers"], req["body"] or None, timeout=timeout,
                       follow_redirects=r["settings"].get("follow", True), block_private=block_private, max_bytes=max_bytes)
            rr.status, rr.reason, rr.size = res.status, res.reason, res.size
            rr.total_ms, rr.timings, rr.content_type = res.timings["total"], res.timings, res.content_type
            response = to_response(res)
            rr.body = response.body
            for c in r.get("captures", []):
                if c.get("on") is False or not c.get("var", "").strip():
                    continue
                value = capture_value(c, response)
                if value is not None:
                    captured[c["var"].strip()] = value
                    rr.captured[c["var"].strip()] = value
            for t in r.get("tests", []):
                passed, detail = checks.run(t, response)
                rr.checks.append(CheckResult(checks.format(t), passed, detail))
        except RequestError as exc:
            rr.error, rr.error_kind = str(exc), "request"
        except TracerError as exc:
            rr.error, rr.error_kind = exc.message, exc.kind
        out.results.append(rr)
        if on_result:
            on_result(rr, i, len(requests))
        if bail and not rr.passed:
            stop = True
        elif delay_ms and i < len(requests) - 1:
            time.sleep(delay_ms / 1000)
    out.duration_ms = (time.perf_counter() - t0) * 1000
    return out
