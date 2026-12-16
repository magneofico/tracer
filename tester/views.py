import time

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
