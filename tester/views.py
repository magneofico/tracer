import base64
import binascii
import io
import json
import re
import time
import zipfile

import yaml

from django.conf import settings
from django.core.cache import cache
from django.http import HttpResponse
from django.views.generic import TemplateView
from rest_framework import status
from rest_framework.response import Response
from rest_framework.views import APIView

from tracerkit.collection import CollectionError, build, dump, expanded_size

from .engine import TracerError, send
from .serializers import SendSerializer


class AppView(TemplateView):
    template_name = "tester/index.html"


class ArchitectureView(TemplateView):
    template_name = "tester/architecture.html"


def client_ip(request):
    forwarded = request.META.get("HTTP_X_FORWARDED_FOR", "")
    return forwarded.split(",")[0].strip() or request.META.get("REMOTE_ADDR", "")


def rate_limited(request) -> bool:
    limit = settings.TRACER_RATE_LIMIT_PER_MINUTE
    if limit <= 0:
        return False
    key = f"tracer:rate:{client_ip(request)}:{int(time.time() // 60)}"
    cache.add(key, 0, timeout=70)
    try:
        return cache.incr(key) > limit
    except ValueError:
        return False


class SendView(APIView):
    """
    Send one HTTP request from the server and return the response with per-phase timings.
    The browser never talks to the target directly, so CORS does not get in the way.
    """

    def post(self, request):
        if rate_limited(request):
            return Response(
                {"ok": False, "error": {"kind": "rate", "message": "Too many requests. Wait a minute and try again."}},
                status=status.HTTP_429_TOO_MANY_REQUESTS,
            )
        serializer = SendSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data
        try:
            result = send(
                data["method"],
                data["url"].strip(),
                data["headers"],
                data["body"] or None,
                timeout=data["timeout"],
                follow_redirects=data["follow_redirects"],
                block_private=settings.TRACER_BLOCK_PRIVATE,
                max_bytes=settings.TRACER_MAX_RESPONSE_BYTES,
            )
        except TracerError as exc:
            return Response({"ok": False, "error": {"kind": exc.kind, "message": exc.message}})
        return Response({"ok": True, **result.__dict__})


MAX_SPEC_BYTES = 3 * 1024 * 1024


class ParseView(APIView):
    """
    Turn pasted JSON or YAML (an OpenAPI spec, a Postman collection) into JSON.
    YAML is parsed with safe_load, so no Python objects can be constructed.
    """

    def post(self, request):
        if rate_limited(request):
            return Response({"detail": "Too many requests. Wait a minute and try again."}, status=status.HTTP_429_TOO_MANY_REQUESTS)
        text = request.data.get("text") if isinstance(request.data, dict) else None
        if not isinstance(text, str) or not text.strip():
            return Response({"detail": "Send the document as {\"text\": \"...\"}."}, status=status.HTTP_400_BAD_REQUEST)
        if len(text.encode()) > MAX_SPEC_BYTES:
            return Response({"detail": "The document is larger than 3 MB."}, status=status.HTTP_400_BAD_REQUEST)
        try:
            data = json.loads(text)
            fmt = "json"
        except ValueError:
            try:
                data = yaml.safe_load(text)
                fmt = "yaml"
            except yaml.YAMLError as exc:
                mark = getattr(exc, "problem_mark", None)
                where = f" (line {mark.line + 1})" if mark else ""
                return Response({"detail": f"This is neither valid JSON nor YAML{where}."}, status=status.HTTP_400_BAD_REQUEST)
        if not isinstance(data, (dict, list)):
            return Response({"detail": "Expected an object, such as a spec or a collection."}, status=status.HTTP_400_BAD_REQUEST)
        try:
            expanded_size(data)
        except (ValueError, RecursionError):
            return Response(
                {"detail": "The document expands to too many nodes or refers to itself (check its YAML anchors)."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        # round-trip through JSON so dates and other YAML types become plain strings
        return Response({"format": fmt, "data": json.loads(json.dumps(data, default=str))})


MAX_COLLECTION_FILES = 1000
MAX_COLLECTION_BYTES = 5 * 1024 * 1024


def too_many(request):
    return Response({"detail": "Too many requests. Wait a minute and try again."}, status=status.HTTP_429_TOO_MANY_REQUESTS)


def bad(message):
    return Response({"detail": message}, status=status.HTTP_400_BAD_REQUEST)


def files_from_zip(raw: bytes) -> dict:
    """Read the .yaml files of a zip, refusing zip bombs (sizes are checked while reading, not trusted)."""
    files, total = {}, 0
    with zipfile.ZipFile(io.BytesIO(raw)) as zf:
        infos = [i for i in zf.infolist() if not i.is_dir()]
        if len(infos) > MAX_COLLECTION_FILES:
            raise CollectionError(f"The zip has more than {MAX_COLLECTION_FILES} files.")
        for info in infos:
            name = info.filename
            if name.startswith("__MACOSX/") or not name.lower().endswith((".yaml", ".yml")):
                continue
            with zf.open(info) as fh:
                data = fh.read(MAX_COLLECTION_BYTES - total + 1)
            total += len(data)
            if total > MAX_COLLECTION_BYTES:
                raise CollectionError("The collection is larger than 5 MB once unzipped.")
            files[name] = data.decode("utf-8", errors="replace")
    return files


class CollectionImportView(APIView):
    """
    Read a Tracer collection folder, sent as {"files": {"path.yaml": "..."}} (a picked folder)
    or {"zip": "<base64>"}, into requests and environments for the browser.
    """

    def post(self, request):
        if rate_limited(request):
            return too_many(request)
        data = request.data if isinstance(request.data, dict) else {}
        try:
            if data.get("zip"):
                try:
                    raw = base64.b64decode(data["zip"], validate=True)
                except (binascii.Error, ValueError, TypeError):
                    return bad("The zip could not be decoded.")
                try:
                    files = files_from_zip(raw)
                except zipfile.BadZipFile:
                    return bad("That file is not a valid zip.")
            else:
                files = data.get("files")
                if not isinstance(files, dict) or not all(isinstance(k, str) and isinstance(v, str) for k, v in files.items()):
                    return bad('Send {"files": {"path.yaml": "text"}} or {"zip": "<base64>"}.')
                if len(files) > MAX_COLLECTION_FILES:
                    return bad(f"More than {MAX_COLLECTION_FILES} files.")
                if sum(len(v.encode()) for v in files.values()) > MAX_COLLECTION_BYTES:
                    return bad("The collection is larger than 5 MB.")
            col = build(files, default_name=str(data.get("name") or "Imported collection")[:120])
        except CollectionError as exc:
            return bad(str(exc))
        if not col.requests:
            return bad("No request files found. A Tracer collection has a tracer.yaml and one .yaml file per request.")
        requests = [{k: v for k, v in r.items() if k != "source"} | {"file": r.get("source", "")} for r in col.requests]
        environments = [{"name": n, "vars": [{"k": k, "v": v, "on": True} for k, v in vars_.items()]}
                        for n, vars_ in col.environments.items()]
        return Response({"name": col.name, "requests": requests, "environments": environments})


class CollectionExportView(APIView):
    """Turn the browser's saved requests into a Tracer collection folder, as a zip download."""

    def post(self, request):
        if rate_limited(request):
            return too_many(request)
        data = request.data if isinstance(request.data, dict) else {}
        requests = data.get("requests")
        if not isinstance(requests, list) or not requests or not all(isinstance(r, dict) for r in requests):
            return bad("Send at least one request.")
        if len(requests) > MAX_COLLECTION_FILES:
            return bad(f"More than {MAX_COLLECTION_FILES} requests.")
        envs = data.get("environments") or {}
        if not isinstance(envs, dict) or not all(isinstance(v, dict) for v in envs.values()):
            return bad("environments should map names to {variable: value}.")
        name = str(data.get("name") or "Tracer collection")[:120]
        try:
            files = dump(name, requests, {str(k): {str(a): str(b) for a, b in v.items()} for k, v in envs.items()},
                         redact=data.get("redact", True) is not False)
        except (KeyError, TypeError, AttributeError, ValueError) as exc:
            return bad(f"A request is missing a field or has the wrong type ({exc}).")
        folder = re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-") or "tracer-collection"
        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
            for rel, text in files.items():
                zf.writestr(f"{folder}/{rel}", text)
        resp = HttpResponse(buf.getvalue(), content_type="application/zip")
        resp["Content-Disposition"] = f'attachment; filename="{folder}.zip"'
        return resp
