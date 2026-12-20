import json
import time

import yaml

from django.conf import settings
from django.core.cache import cache
from django.views.generic import TemplateView
from rest_framework import status
from rest_framework.response import Response
from rest_framework.views import APIView

from .engine import TracerError, send
from .serializers import SendSerializer


class AppView(TemplateView):
    template_name = "tester/index.html"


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


MAX_SPEC_NODES = 200_000


def expanded_size(value, limit=MAX_SPEC_NODES):
    """
    How many nodes the document has once YAML aliases are expanded, as JSON output would.
    Shared nodes are sized once (memo), so an alias bomb is measured without being built.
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
        children = v.values() if isinstance(v, dict) else v
        total = 1
        for child in children:
            total += size(child)
            if total > limit:
                raise ValueError("too large")
        active.discard(key)
        memo[key] = total
        return total

    return size(value)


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
