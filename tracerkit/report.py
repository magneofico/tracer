"""Output for `tracer run`: a live terminal report, JUnit XML, JSON, and GitHub Actions annotations."""
from __future__ import annotations

import json
import os
import sys
import xml.etree.ElementTree as ET
from pathlib import Path

from . import __version__

METHOD_COLOR = {"GET": "32", "POST": "33", "PUT": "34", "PATCH": "35", "DELETE": "31"}
PHASES = (("dns", "DNS", "35"), ("connect", "TCP", "34"), ("tls", "TLS", "95"), ("wait", "Wait", "33"), ("download", "Download", "32"))


class Style:
    def __init__(self, enabled: bool):
        self.enabled = enabled

    def __call__(self, code: str, text) -> str:
        return f"\033[{code}m{text}\033[0m" if self.enabled else str(text)

    def ok(self, t): return self("32", t)
    def bad(self, t): return self("31", t)
    def warn(self, t): return self("33", t)
    def dim(self, t): return self("2", t)
    def bold(self, t): return self("1", t)


def use_color(stream, flag: bool | None) -> bool:
    if flag is not None:
        return flag
    if os.environ.get("NO_COLOR"):
        return False
    if os.environ.get("FORCE_COLOR") or os.environ.get("GITHUB_ACTIONS") == "true":
        return True
    return hasattr(stream, "isatty") and stream.isatty()


def ms(value: float) -> str:
    return f"{value / 1000:.2f} s" if value >= 1000 else f"{value:.0f} ms"


def status_text(style: Style, status) -> str:
    if status is None:
        return style.bad("ERR")
    code = "32" if status < 300 else "36" if status < 400 else "33" if status < 500 else "31"
    return style(code, status)


def short(text: str, n: int = 400) -> str:
    text = text.strip()
    return text if len(text) <= n else text[:n] + " …"


class Pretty:
    """Prints each request as it finishes, then a summary."""

    def __init__(self, stream=None, color: bool | None = None, verbose: bool = False):
        self.out = stream or sys.stdout
        self.s = Style(use_color(stream, color))
        self.verbose = verbose
        self.folder = None
        self.width = 32

    def p(self, text=""):
        print(text, file=self.out, flush=True)

    def start(self, col, env_name: str, requests: list):
        self.width = min(44, max([len(r["name"]) for r in requests] + [12]))
        env = f" · env {self.s.bold(env_name)}" if env_name else ""
        self.p(f"{self.s.bold('tracer')} {self.s.dim('v' + __version__)} · {col.name}{env} · {len(requests)} request{'s' * (len(requests) != 1)}")

    def result(self, rr, i, total):
        s = self.s
        if rr.folder != self.folder:
            self.folder = rr.folder
            self.p()
            if rr.folder:
                self.p(s.dim(rr.folder))
        method = s(METHOD_COLOR.get(rr.method, "37"), rr.method.ljust(6))
        name = rr.name if len(rr.name) <= self.width else rr.name[: self.width - 1] + "…"
        if rr.skipped:
            self.p(f"  {s.dim('↷')} {s.dim(rr.method.ljust(6))} {s.dim(name.ljust(self.width))}  {s.dim('skipped')}")
            return
        mark = s.ok("✓") if rr.passed else s.bad("✗")
        tail = ""
        if rr.status is not None:
            n_ok = sum(c.passed for c in rr.checks)
            checks_txt = ""
            if rr.checks:
                checks_txt = "  " + (s.ok if n_ok == len(rr.checks) else s.bad)(f"{n_ok}/{len(rr.checks)}")
            tail = f"{status_text(s, rr.status)}  {s.dim(ms(rr.total_ms).rjust(7))}{checks_txt}"
        else:
            tail = s.bad(rr.error_kind or "error")
        self.p(f"  {mark} {method} {name.ljust(self.width)}  {tail}")
        if rr.error:
            self.p(f"      {s.bad(rr.error)}")
            if rr.url:
                self.p(f"      {s.dim(rr.url)}")
        if not rr.passed or self.verbose:
            for c in rr.checks:
                if c.passed and not self.verbose:
                    continue
                m = s.ok("✓") if c.passed else s.bad("✗")
                self.p(f"      {m} {c.expr}  {s.dim(c.detail)}")
            if not rr.checks and rr.status is not None and rr.status >= 400:
                self.p(f"      {s.bad('✗')} status {rr.status} (no checks, so 4xx and 5xx count as failures)")
            if rr.status is not None and rr.body and not rr.passed:
                self.p(f"      {s.dim('body')} {s.dim(short(rr.body).replace(chr(10), ' '))}")
        for var in rr.captured:
            self.p(f"      {s.dim('→ saved')} {s('36', '{{' + var + '}}')}")

    def summary(self, result):
        s = self.s
        ran = result.ran
        failed = result.failed
        skipped = len(result.results) - len(ran)
        n_checks = sum(len(r.checks) for r in ran)
        ok_checks = sum(c.passed for r in ran for c in r.checks)
        parts = [f"{len(ran)} request{'s' * (len(ran) != 1)}", s.ok(f"{len(ran) - len(failed)} passed")]
        if failed:
            parts.append(s.bad(f"{len(failed)} failed"))
        if skipped:
            parts.append(s.warn(f"{skipped} skipped"))
        if n_checks:
            parts.append(f"{ok_checks}/{n_checks} checks")
        parts.append(ms(result.duration_ms))
        self.p()
        self.p(" · ".join(parts))


# ---------------------------------------------------------------- files for CI
def to_json(result) -> dict:
    return {
        "tool": f"tracer {__version__}",
        "collection": result.name,
        "environment": result.environment,
        "ok": result.ok,
        "durationMs": round(result.duration_ms, 2),
        "summary": {
            "requests": len(result.ran), "failed": len(result.failed),
            "skipped": len(result.results) - len(result.ran),
            "checks": sum(len(r.checks) for r in result.ran),
            "checksPassed": sum(c.passed for r in result.ran for c in r.checks),
        },
        "results": [
            {
                "name": r.name, "folder": r.folder, "file": r.source, "method": r.method, "url": r.url,
                "status": r.status, "timeMs": round(r.total_ms, 2), "size": r.size, "passed": r.passed,
                "skipped": r.skipped, "error": r.error or None, "timings": r.timings,
                "checks": [{"check": c.expr, "passed": c.passed, "detail": c.detail} for c in r.checks],
                "captured": sorted(r.captured),
            }
            for r in result.results
        ],
    }


def to_junit(result) -> bytes:
    suites = ET.Element("testsuites", name=f"tracer: {result.name}", tests=str(len(result.results)),
                        failures=str(sum(1 for r in result.ran if not r.passed and not r.error)),
                        errors=str(sum(1 for r in result.ran if r.error)), time=f"{result.duration_ms / 1000:.3f}")
    by_folder: dict = {}
    for r in result.results:
        by_folder.setdefault(r.folder or result.name, []).append(r)
    for folder, rows in by_folder.items():
        suite = ET.SubElement(
            suites, "testsuite", name=folder, tests=str(len(rows)),
            failures=str(sum(1 for r in rows if not r.skipped and not r.passed and not r.error)),
            errors=str(sum(1 for r in rows if r.error)), skipped=str(sum(1 for r in rows if r.skipped)),
            time=f"{sum(r.total_ms for r in rows) / 1000:.3f}",
        )
        for r in rows:
            case = ET.SubElement(suite, "testcase", classname=f"{result.name}.{folder}", name=f"{r.method} {r.name}",
                                 time=f"{r.total_ms / 1000:.3f}", file=r.source or "")
            if r.skipped:
                ET.SubElement(case, "skipped", message="skipped after an earlier failure (--bail)")
            elif r.error:
                ET.SubElement(case, "error", message=r.error, type=r.error_kind or "error").text = r.url
            elif not r.passed:
                failed = [c for c in r.checks if not c.passed]
                message = "; ".join(f"{c.expr} ({c.detail})" for c in failed) or f"status {r.status}"
                details = "\n".join([f"{r.method} {r.url} -> {r.status}"] + [f"FAIL {c.expr}: {c.detail}" for c in failed])
                if r.body:
                    details += "\n\n" + short(r.body, 2000)
                ET.SubElement(case, "failure", message=message, type="check").text = details
    ET.indent(suites)
    return b'<?xml version="1.0" encoding="UTF-8"?>\n' + ET.tostring(suites, encoding="utf-8")


def _gh_escape(text: str, prop: bool = False) -> str:
    text = str(text).replace("%", "%25").replace("\r", "%0D").replace("\n", "%0A")
    if prop:
        text = text.replace(":", "%3A").replace(",", "%2C")
    return text


def github(result, root: Path | None, stream=None):
    """Annotate failures on the request's file, and add a table to the job summary."""
    stream = stream or sys.stdout
    for r in result.ran:
        if r.passed:
            continue
        file = ""
        if r.source and root is not None:
            file = os.path.relpath(Path(root) / r.source)
        msg = r.error or "; ".join(f"{c.expr} ({c.detail})" for c in r.checks if not c.passed) or f"status {r.status}"
        loc = f"file={_gh_escape(file, True)}," if file else ""
        print(f"::error {loc}title={_gh_escape('tracer: ' + r.name, True)}::{_gh_escape(msg)}", file=stream)
    summary = os.environ.get("GITHUB_STEP_SUMMARY")
    if not summary:
        return
    lines = [f"### tracer · {result.name}" + (f" · `{result.environment}`" if result.environment else ""), "",
             "| | Request | Status | Time | Checks |", "|---|---|---|---|---|"]
    for r in result.results:
        mark = "⏭️" if r.skipped else "✅" if r.passed else "❌"
        n = f"{sum(c.passed for c in r.checks)}/{len(r.checks)}" if r.checks else "–"
        status = "skipped" if r.skipped else (r.status if r.status is not None else r.error_kind or "error")
        lines.append(f"| {mark} | `{r.method}` {r.name} | {status} | {ms(r.total_ms) if r.status else ''} | {n} |")
    lines += ["", f"{len(result.ran) - len(result.failed)}/{len(result.ran)} passed in {ms(result.duration_ms)}", ""]
    with open(summary, "a", encoding="utf-8") as fh:
        fh.write("\n".join(lines))


# ---------------------------------------------------------------- tracer send
def waterfall(style: Style, timings: dict, width: int = 36) -> list:
    phases = [(k, label, color) for k, label, color in PHASES if timings.get(k) is not None]
    total = sum(timings[k] for k, _, _ in phases) or 1
    lines, offset = [], 0.0
    for key, label, color in phases:
        start = round(offset / total * width)
        length = max(1, round(timings[key] / total * width))
        offset += timings[key]
        bar = " " * start + style(color, "█" * length)
        lines.append(f"  {label.ljust(9)}{bar}{' ' * max(0, width - start - length)}  {ms(timings[key]).rjust(8)}")
    lines.append(f"  {style.bold('Total'.ljust(9))}{' ' * width}  {style.bold(ms(timings.get('total', total)).rjust(8))}")
    return lines
