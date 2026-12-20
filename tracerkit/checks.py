"""
No-code checks, the same rules as the browser (tester/static/tester/js/checks.js).

A check is {subject, prop, op, value}. In collection files it is written as one line:

    status == 200
    time < 1500
    size < 100000
    body contains "ok"
    header content-type contains json
    $.data[0].id exists
    $.role == editor
    $.email matches ^[^@]+@example\\.com$
"""
from __future__ import annotations

import json
import re
from dataclasses import dataclass

from .jsonpath import PathError, normalize, query

SUBJECTS = ("status", "time", "header", "json", "body", "size")
OPS = {"eq": "==", "neq": "!=", "lt": "<", "gt": ">", "contains": "contains", "exists": "exists", "matches": "matches"}
SYMBOL_TO_OP = {v: k for k, v in OPS.items()}

_EXPR = re.compile(
    r"""^\s*
    (?:
      (?P<simple>status|time|size|body)
    | header\s+(?P<header>\S+)
    | json\s+(?P<json>\S+)
    | (?P<path>\$\S*)
    )
    \s+(?P<op>==|!=|<|>|contains|exists|matches)
    (?:\s+(?P<value>.*?))?\s*$""",
    re.X,
)


class CheckSyntaxError(ValueError):
    pass


def parse(expr: str) -> dict:
    """'status == 200' -> {'subject': 'status', 'prop': '', 'op': 'eq', 'value': '200'}"""
    m = _EXPR.match(str(expr))
    if not m:
        raise CheckSyntaxError(
            f"Can't read the check {expr!r}. Write it like 'status == 200', 'time < 1500', "
            "'header content-type contains json' or '$.id exists'."
        )
    if m["simple"]:
        subject, prop = m["simple"], ""
    elif m["header"]:
        subject, prop = "header", m["header"]
    else:
        subject, prop = "json", normalize(m["json"] or m["path"])
    op = SYMBOL_TO_OP[m["op"]]
    value = m["value"] or ""
    if len(value) >= 2 and value[0] == value[-1] == '"':
        try:
            value = json.loads(value)
        except ValueError:
            pass
    if op != "exists" and value == "" and m["value"] is None:
        raise CheckSyntaxError(f"The check {expr!r} needs a value after {m['op']}.")
    return {"subject": subject, "prop": prop, "op": op, "value": str(value)}


def format(check: dict) -> str:  # noqa: A001 - mirrors parse()
    subject = check.get("subject", "status")
    op = check.get("op", "eq")
    if subject == "json":
        head = normalize(check.get("prop"))
    elif subject == "header":
        head = f"header {check.get('prop', '').strip() or 'content-type'}"
    else:
        head = subject
    if op == "exists":
        return f"{head} exists"
    value = str(check.get("value", ""))
    if value == "" or value != value.strip() or value.startswith('"'):
        value = json.dumps(value, ensure_ascii=False)
    return f"{head} {OPS.get(op, op)} {value}"


@dataclass
class Response:
    """What checks and captures look at."""
    status: int
    total_ms: float
    size: int
    body: str
    headers: list
    json: object = None
    is_json: bool = False


def _js_str(v) -> str:
    if v is None:
        return "null"
    if isinstance(v, bool):
        return "true" if v else "false"
    if isinstance(v, float) and v.is_integer():
        return str(int(v))
    if isinstance(v, (dict, list)):
        return json.dumps(v, separators=(",", ":"), ensure_ascii=False)
    return str(v)


def _num(v):
    try:
        return float(v)
    except (TypeError, ValueError):
        return None


def _equal(v, expected: str) -> bool:
    if isinstance(v, (dict, list)):
        return json.dumps(v, separators=(",", ":"), ensure_ascii=False) == expected.strip()
    if isinstance(v, bool):
        return v == (expected == "true")
    if isinstance(v, (int, float)):
        n = _num(expected)
        return n is not None and v == n
    if v is None:
        return expected == "null"
    return v == expected


def actual(check: dict, res: Response):
    """Return (found, value, error)."""
    subject = check.get("subject")
    if subject == "status":
        return True, res.status, None
    if subject == "time":
        return True, round(res.total_ms), None
    if subject == "size":
        return True, res.size, None
    if subject == "body":
        return True, res.body, None
    if subject == "header":
        name = str(check.get("prop", "")).strip().lower()
        for k, v in res.headers:
            if k.lower() == name:
                return True, v, None
        return False, None, None
    if subject == "json":
        if not res.is_json:
            return False, None, "The body is not JSON"
        try:
            found, value, _ = query(res.json, check.get("prop") or "$")
            return found, value, None
        except PathError as exc:
            return False, None, str(exc)
    return False, None, f"Unknown subject {subject!r}"


def _show(v) -> str:
    if isinstance(v, str):
        return json.dumps(v[:120] + "…" if len(v) > 120 else v, ensure_ascii=False)
    return _js_str(v)


def run(check: dict, res: Response) -> tuple[bool, str]:
    """Return (passed, detail)."""
    found, v, error = actual(check, res)
    if error:
        return False, error
    op = check.get("op")
    expected = str(check.get("value", ""))
    if op == "exists":
        passed = found  # a key holding null still exists, as in the browser
    elif op == "eq":
        passed = found and _equal(v, expected)
    elif op == "neq":
        passed = not (found and _equal(v, expected))
    elif op in ("lt", "gt"):
        a, b = _num(v), _num(expected)
        passed = found and a is not None and b is not None and (a < b if op == "lt" else a > b)
    elif op == "contains":
        if isinstance(v, list):
            passed = found and any(_js_str(x) == expected for x in v)
        else:
            passed = found and expected in _js_str(v)
    elif op == "matches":
        try:
            passed = found and re.search(expected, _js_str(v)) is not None
        except re.error:
            return False, "Invalid regex"
    else:
        return False, f"Unknown comparison {op!r}"
    return passed, (f"got {_show(v)}" if found else "not found in the response")
