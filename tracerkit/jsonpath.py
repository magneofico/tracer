"""
A small JSON path, the same dialect as the browser (tester/static/tester/js/jsonpath.js):
$.a.b, $.a[0], $.a[-1], $['a b'], $.items[*].name and $..name (recursive).
"""
from __future__ import annotations

import re

_NAME = re.compile(r"[A-Za-z_$][\w$-]*|\*")


class PathError(ValueError):
    pass


def normalize(path: str | None) -> str:
    """'$.a', '.a', 'a' and '[0]' all mean the same path."""
    p = (path or "").strip()
    if not p:
        return "$"
    if p.startswith("$"):
        return p
    return "$" + ("" if p.startswith((".", "[")) else ".") + p


def _tokens(path: str) -> list[tuple[str, object]]:
    p = path.strip()
    if p.startswith("$"):
        p = p[1:]
    out: list[tuple[str, object]] = []
    i = 0
    while i < len(p):
        if p.startswith("..", i):
            i += 2
            m = _NAME.match(p, i)
            if not m:
                raise PathError("Expected a name after ..")
            out.append(("deep", m.group()))
            i = m.end()
        elif p[i] == ".":
            i += 1
            m = _NAME.match(p, i)
            if not m:
                raise PathError(f'Expected a name after "." at {i}')
            out.append(("all", None) if m.group() == "*" else ("key", m.group()))
            i = m.end()
        elif p[i] == "[":
            end = p.find("]", i)
            if end == -1:
                raise PathError("Missing ]")
            inner = p[i + 1:end].strip()
            if inner == "*":
                out.append(("all", None))
            elif re.fullmatch(r"-?\d+", inner):
                out.append(("index", int(inner)))
            elif re.fullmatch(r"(['\"]).*\1", inner):
                out.append(("key", inner[1:-1]))
            else:
                raise PathError(f"Unsupported selector [{inner}]")
            i = end + 1
        elif i == 0 and re.match(r"[A-Za-z_]", p[i]):
            m = _NAME.match(p, i)
            out.append(("key", m.group()))
            i = m.end()
        else:
            raise PathError(f'Unexpected "{p[i]}"')
    return out


def _collect(node, name, acc):
    if isinstance(node, dict):
        items = node.items()
    elif isinstance(node, list):
        items = ((str(i), v) for i, v in enumerate(node))
    else:
        return acc
    for k, v in items:
        if name == "*" or k == name:
            acc.append(v)
        _collect(v, name, acc)
    return acc


def query(data, path: str) -> tuple[bool, object, bool]:
    """Return (found, value, multi). multi is True when a wildcard or recursive step was used."""
    current = [data]
    multi = False
    for kind, arg in _tokens(path):
        nxt = []
        for node in current:
            if kind == "deep":
                multi = True
                _collect(node, arg, nxt)
            elif kind == "all":
                multi = True
                if isinstance(node, dict):
                    nxt.extend(node.values())
                elif isinstance(node, list):
                    nxt.extend(node)
            elif kind == "index":
                if isinstance(node, list):
                    idx = arg + len(node) if arg < 0 else arg
                    if 0 <= idx < len(node):
                        nxt.append(node[idx])
            elif isinstance(node, dict) and arg in node:
                nxt.append(node[arg])
        current = nxt
    if multi:
        return bool(current), current, True
    return bool(current), (current[0] if current else None), False
