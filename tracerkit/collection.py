"""
Tracer collections are plain files you keep in git, next to the code they test:

    api-tests/
      tracer.yaml                # marks the collection: name, version
      environments/
        local.yaml               # baseUrl: http://localhost:8000
        staging.yaml
      auth/
        log-in.yaml              # one request per file
      users/
        list-users.yaml

A request file:

    name: Log in
    seq: 1                       # order inside its folder (optional)
    method: POST
    url: "{{baseUrl}}/demo/login/"
    headers:
      Accept: application/json
    body:
      json: {username: neo, password: tracer}
    tests:
      - status == 200
      - $.access_token exists
    capture:
      token: $.access_token      # saved for the requests after this one

Requests use the same shape as the browser app (see blank_request), so the CLI, the
server's import/export endpoints and the UI all agree on what a request is.
"""
from __future__ import annotations

import json
import difflib
import re
from dataclasses import dataclass, field
from pathlib import Path, PurePosixPath
from urllib.parse import quote

import yaml

from . import checks
from .engine import METHODS
from .jsonpath import normalize

FORMAT_VERSION = 1
MARKER = "tracer.yaml"
ENV_DIR = "environments"
MAX_NODES = 200_000
REQUEST_KEYS = {
    "name", "description", "seq", "method", "url", "params", "params_disabled", "headers", "headers_disabled",
    "body", "auth", "tests", "capture", "follow_redirects", "send_from",
}
SECRET_NAME = re.compile(r"token|secret|passw|api[-_]?key|auth|cookie|session|private", re.I)


class CollectionError(ValueError):
    """A collection that can't be read, with the file it came from."""


@dataclass
class Collection:
    name: str
    requests: list = field(default_factory=list)
    environments: dict = field(default_factory=dict)  # name -> {var: value}
    root: Path | None = None


def blank_request() -> dict:
    return {
        "name": "Untitled request", "folder": "", "method": "GET", "url": "", "params": [], "headers": [],
        "body": {"type": "none", "json": "", "text": "", "form": [], "graphql": {"query": "", "variables": ""}},
        "auth": {"type": "none", "token": "", "username": "", "password": "", "key": "X-API-Key", "value": "", "in": "header"},
        "tests": [], "captures": [], "settings": {"mode": "server", "follow": True},
    }


# ---------------------------------------------------------------- YAML safety
def expanded_size(value, limit=MAX_NODES) -> int:
    """
    How many nodes a parsed document has once YAML aliases are expanded, as JSON output would.
    Shared nodes are sized once, so an alias bomb is measured without being built.
    Raises ValueError on a cycle or once the count passes `limit`.
    """
    memo, active = {}, set()

    def size(v):
        if not isinstance(v, (dict, list)):
            return 1
        key = id(v)
        if key in memo:
            return memo[key]
        if key in active:
            raise ValueError("cycle")
        active.add(key)
        total = 1
        for child in (v.values() if isinstance(v, dict) else v):
            total += size(child)
            if total > limit:
                raise ValueError("too large")
        active.discard(key)
        memo[key] = total
        return total

    return size(value)


def safe_yaml(text: str, where: str):
    try:
        doc = yaml.safe_load(text)
    except yaml.YAMLError as exc:
        mark = getattr(exc, "problem_mark", None)
        line = f" (line {mark.line + 1})" if mark else ""
        raise CollectionError(f"{where}: not valid YAML{line}.") from None
    try:
        expanded_size(doc)
    except (ValueError, RecursionError):
        raise CollectionError(f"{where}: expands to too many nodes or refers to itself.") from None
    return doc


# ---------------------------------------------------------------- scalars
def _text(v) -> str:
    if v is None:
        return ""
    if isinstance(v, bool):
        return "true" if v else "false"
    if isinstance(v, (dict, list)):
        return json.dumps(v, ensure_ascii=False)
    return str(v)


def _pairs(value, where: str, sep: str = ":") -> list:
    """A mapping, a list of 'Key: value' strings, or a list of {name, value} -> [(k, v)]."""
    if value is None:
        return []
    if isinstance(value, dict):
        return [(str(k), _text(v)) for k, v in value.items()]
    if isinstance(value, list):
        out = []
        for item in value:
            if isinstance(item, dict) and "name" in item:
                out.append((str(item["name"]), _text(item.get("value"))))
            elif isinstance(item, str) and sep in item:
                k, v = item.split(sep, 1)
                out.append((k.strip(), v.strip()))
            else:
                raise CollectionError(f"{where}: can't read {item!r}; use 'Name{sep} value'.")
        return out
    raise CollectionError(f"{where}: expected a mapping or a list.")


def params_from_url(url: str) -> list:
    query = url.split("#", 1)[0].split("?", 1)
    if len(query) < 2 or not query[1]:
        return []
    out = []
    for pair in query[1].split("&"):
        if not pair:
            continue
        k, _, v = pair.partition("=")
        out.append({"k": k, "v": v, "on": True})
    return out


# ---------------------------------------------------------------- captures
def parse_capture(var: str, expr, where: str) -> dict:
    """'$.access_token' -> json, 'header x-request-id' -> header, 'status' -> status."""
    text = _text(expr).strip()
    if text == "status":
        return {"var": var, "from": "status", "path": "", "on": True}
    m = re.match(r"header\s+(\S+)$", text)
    if m:
        return {"var": var, "from": "header", "path": m.group(1), "on": True}
    m = re.match(r"(?:json\s+)?(\$.*)$", text)
    if m:
        return {"var": var, "from": "json", "path": m.group(1), "on": True}
    raise CollectionError(f"{where}: capture {var!r} should be a JSON path like $.token, 'header name' or 'status'.")


def format_capture(c: dict) -> str:
    if c.get("from") == "status":
        return "status"
    if c.get("from") == "header":
        return f"header {c.get('path', '').strip()}"
    return normalize(c.get("path"))


# ---------------------------------------------------------------- request <-> document
def request_from_doc(doc, where: str, folder: str = "", default_name: str = "") -> dict:
    if not isinstance(doc, dict):
        raise CollectionError(f"{where}: a request file should be a mapping with at least 'url'.")
    unknown = set(doc) - REQUEST_KEYS
    if unknown:
        key = sorted(map(str, unknown))[0]
        close = difflib.get_close_matches(key.lower(), REQUEST_KEYS, n=1, cutoff=0.6)
        hint = f" (did you mean '{close[0]}'?)" if close else f". Allowed: {', '.join(sorted(REQUEST_KEYS))}"
        raise CollectionError(f"{where}: unknown key '{key}'{hint}.")
    r = blank_request()
    r["name"] = _text(doc.get("name")) or default_name or "Untitled request"
    r["folder"] = folder
    r["seq"] = doc.get("seq")
    r["source"] = where

    method = _text(doc.get("method") or "GET").upper()
    if method not in METHODS:
        raise CollectionError(f"{where}: method {method} isn't supported (use {', '.join(METHODS)}).")
    r["method"] = method

    url = _text(doc.get("url")).strip()
    if not url:
        raise CollectionError(f"{where}: 'url' is required.")
    extra = _pairs(doc.get("params"), f"{where} params", "=")
    if extra:
        qs = "&".join(f"{quote(k, safe='{}$-_.~')}={quote(v, safe='{}$-_.~')}" for k, v in extra)
        url += ("&" if "?" in url else "?") + qs
    r["url"] = url
    r["params"] = params_from_url(url) + [
        {"k": k, "v": v, "on": False} for k, v in _pairs(doc.get("params_disabled"), f"{where} params_disabled", "=")
    ]
    r["headers"] = [{"k": k, "v": v, "on": True} for k, v in _pairs(doc.get("headers"), f"{where} headers")] + [
        {"k": k, "v": v, "on": False} for k, v in _pairs(doc.get("headers_disabled"), f"{where} headers_disabled")
    ]

    body = doc.get("body")
    if isinstance(body, str):
        body = {"text": body}
    if body is not None:
        if not isinstance(body, dict) or len(body) != 1:
            raise CollectionError(f"{where}: 'body' needs exactly one of json, form, text or graphql.")
        (kind, value), = body.items()
        b = r["body"]
        if kind == "json":
            b["type"] = "json"
            b["json"] = value if isinstance(value, str) else json.dumps(value, indent=2, ensure_ascii=False)
        elif kind == "form":
            b["type"] = "form"
            b["form"] = [{"k": k, "v": v, "on": True} for k, v in _pairs(value, f"{where} body.form", "=")]
        elif kind == "text":
            b["type"] = "text"
            b["text"] = _text(value)
        elif kind == "graphql":
            if not isinstance(value, dict) or "query" not in value:
                raise CollectionError(f"{where}: body.graphql needs a 'query'.")
            variables = value.get("variables")
            b["type"] = "graphql"
            b["graphql"] = {
                "query": _text(value["query"]),
                "variables": "" if variables is None else variables if isinstance(variables, str)
                else json.dumps(variables, indent=2, ensure_ascii=False),
            }
        else:
            raise CollectionError(f"{where}: unknown body type {kind!r} (use json, form, text or graphql).")

    auth = doc.get("auth")
    if auth is not None:
        if not isinstance(auth, dict) or len(auth) != 1:
            raise CollectionError(f"{where}: 'auth' needs exactly one of bearer, basic or apikey.")
        (kind, value), = auth.items()
        a = r["auth"]
        if kind == "bearer":
            a.update(type="bearer", token=_text(value.get("token") if isinstance(value, dict) else value))
        elif kind == "basic" and isinstance(value, dict):
            a.update(type="basic", username=_text(value.get("username")), password=_text(value.get("password")))
        elif kind == "apikey" and isinstance(value, dict):
            where_to = _text(value.get("in") or "header")
            if where_to not in ("header", "query"):
                raise CollectionError(f"{where}: auth.apikey.in must be header or query.")
            a.update(type="apikey", key=_text(value.get("key") or "X-API-Key"), value=_text(value.get("value")), **{"in": where_to})
        else:
            raise CollectionError(f"{where}: unknown auth {kind!r} (use bearer, basic or apikey).")

    tests = doc.get("tests") or []
    if not isinstance(tests, list):
        raise CollectionError(f"{where}: 'tests' should be a list like ['status == 200'].")
    for t in tests:
        try:
            r["tests"].append(dict(t) if isinstance(t, dict) else checks.parse(t))
        except checks.CheckSyntaxError as exc:
            raise CollectionError(f"{where}: {exc}") from None

    capture = doc.get("capture") or {}
    if not isinstance(capture, dict):
        raise CollectionError(f"{where}: 'capture' should map variable names to a source, like token: $.access_token.")
    r["captures"] = [parse_capture(str(k), v, where) for k, v in capture.items()]

    if doc.get("follow_redirects") is False:
        r["settings"]["follow"] = False
    if doc.get("send_from") == "browser":
        r["settings"]["mode"] = "browser"
    return r


def _maybe_json(text: str):
    try:
        return json.loads(text) if text.strip() else None
    except ValueError:
        return text


def request_to_doc(r: dict, seq: int | None = None) -> dict:
    doc: dict = {"name": r.get("name") or "Untitled request"}
    if seq is not None:
        doc["seq"] = seq
    doc["method"] = r.get("method", "GET")
    doc["url"] = r.get("url", "")

    disabled = [p for p in r.get("params", []) if p.get("on") is False and (p.get("k") or p.get("v"))]
    if disabled:
        doc["params_disabled"] = {p["k"]: p.get("v", "") for p in disabled}

    def header_block(rows):
        keys = [h["k"] for h in rows]
        if len(set(k.lower() for k in keys)) != len(keys):
            return [f"{h['k']}: {h.get('v', '')}" for h in rows]
        return {h["k"]: h.get("v", "") for h in rows}

    on = [h for h in r.get("headers", []) if h.get("k", "").strip() and h.get("on") is not False]
    off = [h for h in r.get("headers", []) if h.get("k", "").strip() and h.get("on") is False]
    if on:
        doc["headers"] = header_block(on)
    if off:
        doc["headers_disabled"] = header_block(off)

    b = r.get("body") or {}
    kind = b.get("type", "none")
    if kind == "json" and (b.get("json") or "").strip():
        doc["body"] = {"json": _maybe_json(b["json"])}
    elif kind == "form":
        rows = [f for f in b.get("form", []) if f.get("k") and f.get("on") is not False]
        if rows:
            doc["body"] = {"form": {f["k"]: f.get("v", "") for f in rows}}
    elif kind == "text" and b.get("text"):
        doc["body"] = {"text": b["text"]}
    elif kind == "graphql" and (b.get("graphql") or {}).get("query", "").strip():
        g = b["graphql"]
        gql = {"query": g["query"]}
        if (g.get("variables") or "").strip():
            gql["variables"] = _maybe_json(g["variables"])
        doc["body"] = {"graphql": gql}

    a = r.get("auth") or {}
    if a.get("type") == "bearer":
        doc["auth"] = {"bearer": a.get("token", "")}
    elif a.get("type") == "basic":
        doc["auth"] = {"basic": {"username": a.get("username", ""), "password": a.get("password", "")}}
    elif a.get("type") == "apikey":
        doc["auth"] = {"apikey": {"key": a.get("key", ""), "value": a.get("value", ""), "in": a.get("in", "header")}}

    tests = [checks.format(t) for t in r.get("tests", []) if t.get("subject")]
    if tests:
        doc["tests"] = tests
    caps = {c["var"]: format_capture(c) for c in r.get("captures", []) if c.get("var") and c.get("on") is not False}
    if caps:
        doc["capture"] = caps

    settings = r.get("settings") or {}
    if settings.get("follow") is False:
        doc["follow_redirects"] = False
    if settings.get("mode") == "browser":
        doc["send_from"] = "browser"
    return doc


# ---------------------------------------------------------------- YAML output
class _Dumper(yaml.SafeDumper):
    pass


def _str(dumper, value):
    style = "|" if "\n" in value else None
    return dumper.represent_scalar("tag:yaml.org,2002:str", value, style=style)


_Dumper.add_representer(str, _str)


def to_yaml(doc) -> str:
    return yaml.dump(doc, Dumper=_Dumper, sort_keys=False, allow_unicode=True, default_flow_style=False, width=100)


# ---------------------------------------------------------------- whole collections
def _slug(name: str) -> str:
    s = re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-")
    return s[:60] or "request"


def _dirname(part: str) -> str:
    s = re.sub(r'[\\/:*?"<>|\x00-\x1f]+', "-", part).strip(" .")
    return s or "folder"


def _is_request_path(rel: PurePosixPath) -> bool:
    if rel.suffix not in (".yaml", ".yml") or rel.name == MARKER:
        return False
    if any(p.startswith(".") for p in rel.parts):
        return False
    return not (len(rel.parts) > 1 and rel.parts[0] == ENV_DIR)


def _folder_rank(folder: str, order: list) -> int:
    """Root requests first, then folders in the order tracer.yaml lists them, then the rest by name."""
    if not folder:
        return -1
    for i, f in enumerate(order):
        if folder == f or folder.startswith(f + " / "):
            return i
    return len(order)


def build(files: dict, *, default_name: str = "Collection", root: Path | None = None) -> Collection:
    """Assemble a collection from {relative/path.yaml: text}."""
    paths = {PurePosixPath(k.replace("\\", "/").lstrip("/")): v for k, v in files.items()}
    # a zip or folder may wrap everything in one top directory: find where tracer.yaml lives
    markers = sorted((p for p in paths if p.name == MARKER), key=lambda p: len(p.parts))
    base = markers[0].parent if markers else PurePosixPath(".")
    if markers or base != PurePosixPath("."):
        paths = {p.relative_to(base): v for p, v in paths.items() if base == PurePosixPath(".") or base in p.parents}

    meta = {}
    if PurePosixPath(MARKER) in paths:
        meta = safe_yaml(paths[PurePosixPath(MARKER)], MARKER) or {}
        if not isinstance(meta, dict):
            raise CollectionError(f"{MARKER}: expected a mapping like 'name: My API'.")
    col = Collection(name=_text(meta.get("name")) or default_name, root=root)

    for env_name, env_vars in (meta.get("environments") or {}).items():
        col.environments[str(env_name)] = {str(k): _text(v) for k, v in (env_vars or {}).items()}

    order = [str(f) for f in (meta.get("folders") or []) if isinstance(f, str)]
    items = []
    for rel, text in paths.items():
        where = str(rel)
        if len(rel.parts) == 2 and rel.parts[0] == ENV_DIR and rel.suffix in (".yaml", ".yml"):
            env = safe_yaml(text, where) or {}
            if not isinstance(env, dict):
                raise CollectionError(f"{where}: an environment should map names to values, like baseUrl: http://localhost:8000.")
            col.environments[rel.stem] = {str(k): _text(v) for k, v in env.items()}
            continue
        if not _is_request_path(rel):
            continue
        doc = safe_yaml(text, where)
        folder = " / ".join(rel.parts[:-1])
        r = request_from_doc(doc, where, folder=folder, default_name=rel.stem.replace("-", " "))
        seq = r.pop("seq", None)
        items.append(((_folder_rank(folder, order), rel.parts[:-1], seq if isinstance(seq, (int, float)) else float("inf"), rel.name), r))
    items.sort(key=lambda x: x[0])
    col.requests = [r for _, r in items]
    return col


def load(path) -> Collection:
    """Load a collection folder, or a single request file."""
    path = Path(path)
    if not path.exists():
        raise CollectionError(f"{path}: no such file or folder.")
    if path.is_file():
        files = {path.name: path.read_text(encoding="utf-8")}
        col = build(files, default_name=path.stem, root=path.parent)
        if not col.requests:
            raise CollectionError(f"{path}: not a request file.")
        return col
    files = {}
    for f in sorted(path.rglob("*")):
        rel = f.relative_to(path)
        if f.is_file() and f.suffix in (".yaml", ".yml") and not any(p.startswith(".") for p in rel.parts):
            files[rel.as_posix()] = f.read_text(encoding="utf-8")
    col = build(files, default_name=path.resolve().name, root=path)
    if not col.requests:
        raise CollectionError(f"{path}: no request files found (any .yaml file outside environments/).")
    return col


def dump(name: str, requests: list, environments: dict | None = None, *, redact: bool = True) -> dict:
    """Turn requests (browser shape) into {relative/path.yaml: text}."""
    header = (
        f"# Tracer collection: one request per .yaml file, folders are folders.\n"
        f"# Run it:  tracer run . -e <environment>      (pip install git+https://github.com/magneofico/tracer)\n"
    )
    folders = []
    for r in requests:
        f = " / ".join(_dirname(p.strip()) for p in (r.get("folder") or "").split(" / ") if p.strip())
        if f and f not in folders:
            folders.append(f)
    meta = {"name": name or "Collection", "version": FORMAT_VERSION}
    if len(folders) > 1:
        meta["folders"] = folders  # run order across folders
    files = {MARKER: header + to_yaml(meta)}
    used: set[str] = set()
    seq_by_folder: dict[str, int] = {}
    for r in requests:
        folder = r.get("folder") or ""
        parts = [_dirname(p.strip()) for p in folder.split(" / ") if p.strip()]
        seq = seq_by_folder[folder] = seq_by_folder.get(folder, 0) + 1
        stem = _slug(r.get("name") or "request")
        if parts[:1] == [ENV_DIR]:  # that folder name is reserved for environments
            parts[0] = f"{ENV_DIR}-requests"
        if not parts and stem == "tracer":
            stem = "tracer-request"
        rel = "/".join(parts + [f"{stem}.yaml"])
        n = 2
        while rel.lower() in used:
            rel = "/".join(parts + [f"{stem}-{n}.yaml"])
            n += 1
        used.add(rel.lower())
        files[rel] = to_yaml(request_to_doc(r, seq))
    for env_name, env_vars in (environments or {}).items():
        values = {k: ("" if redact and SECRET_NAME.search(k) else v) for k, v in env_vars.items()}
        note = "# Secret-looking values are left empty: set them as environment variables instead.\n" if redact and any(
            SECRET_NAME.search(k) for k in env_vars) else ""
        files[f"{ENV_DIR}/{_dirname(env_name)}.yaml"] = note + (to_yaml(values) if values else "{}\n")
    return files


def write(files: dict, target) -> list:
    """Write {relative/path: text} under target. Refuses paths that escape it."""
    target = Path(target).resolve()
    written = []
    for rel, text in files.items():
        dest = (target / rel).resolve()
        if target not in dest.parents:
            raise CollectionError(f"{rel}: refusing to write outside {target}.")
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_text(text, encoding="utf-8")
        written.append(dest)
    return written
