"""
A small built-in API to try Tracer against: users CRUD, echo, status codes,
delays and a bearer-token route. Nothing is stored; writes are validated and echoed.
"""
import time

from rest_framework import status
from rest_framework.decorators import api_view
from rest_framework.response import Response

from .serializers import DemoUserSerializer

USERS = [
    {"id": 1, "name": "Ada Lovelace", "email": "ada@example.com", "role": "admin"},
    {"id": 2, "name": "Alan Turing", "email": "alan@example.com", "role": "editor"},
    {"id": 3, "name": "Grace Hopper", "email": "grace@example.com", "role": "admin"},
    {"id": 4, "name": "Linus Torvalds", "email": "linus@example.com", "role": "viewer"},
    {"id": 5, "name": "Margaret Hamilton", "email": "margaret@example.com", "role": "editor"},
    {"id": 6, "name": "Guido van Rossum", "email": "guido@example.com", "role": "viewer"},
    {"id": 7, "name": "Barbara Liskov", "email": "barbara@example.com", "role": "editor"},
    {"id": 8, "name": "Dennis Ritchie", "email": "dennis@example.com", "role": "viewer"},
]
DEMO_TOKEN = "demo-token"
ALL = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"]


def find(user_id):
    return next((u for u in USERS if u["id"] == user_id), None)


@api_view(["GET", "POST"])
def users(request):
    if request.method == "POST":
        serializer = DemoUserSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        return Response({"id": len(USERS) + 1, **serializer.validated_data}, status=status.HTTP_201_CREATED)

    items = USERS
    query = request.query_params.get("q", "").lower()
    role = request.query_params.get("role")
    if query:
        items = [u for u in items if query in u["name"].lower() or query in u["email"]]
    if role:
        items = [u for u in items if u["role"] == role]
    try:
        limit = max(1, min(int(request.query_params.get("limit", 50)), 50))
    except ValueError:
        limit = 50
    return Response({"count": len(items), "data": items[:limit]})


@api_view(["GET", "PUT", "PATCH", "DELETE"])
def user_detail(request, user_id):
    user = find(user_id)
    if user is None:
        return Response({"detail": f"User {user_id} not found."}, status=status.HTTP_404_NOT_FOUND)
    if request.method == "GET":
        return Response(user)
    if request.method == "DELETE":
        return Response(status=status.HTTP_204_NO_CONTENT)
    serializer = DemoUserSerializer(user, data=request.data, partial=request.method == "PATCH")
    serializer.is_valid(raise_exception=True)
    return Response({**user, **serializer.validated_data})


@api_view(ALL)
def echo(request):
    """Return exactly what was received: useful for checking headers, auth and bodies."""
    skip = ("HTTP_X_VERCEL", "HTTP_X_FORWARDED", "HTTP_X_REAL_IP", "HTTP_FORWARDED")
    headers = {
        k[5:].replace("_", "-").title(): v
        for k, v in request.META.items()
        if k.startswith("HTTP_") and not k.startswith(skip)
    }
    if request.META.get("CONTENT_TYPE"):
        headers["Content-Type"] = request.META["CONTENT_TYPE"]
    try:
        body = request.data
    except Exception:  # unparseable body: show it raw
        body = request.body.decode(errors="replace")
    return Response(
        {"method": request.method, "path": request.path, "query": request.query_params, "headers": headers, "body": body}
    )


@api_view(ALL)
def status_code(request, code):
    if not 200 <= code <= 599:
        return Response({"detail": "Use a status code from 200 to 599."}, status=status.HTTP_400_BAD_REQUEST)
    if code == 204 or code == 304:
        return Response(status=code)
    return Response({"status": code}, status=code)


@api_view(["GET"])
def delay(request, ms):
    ms = min(ms, 3000)
    time.sleep(ms / 1000)
    return Response({"delayed_ms": ms})


@api_view(["GET"])
def secure(request):
    if request.headers.get("Authorization") != f"Bearer {DEMO_TOKEN}":
        return Response(
            {"detail": f"Send the header Authorization: Bearer {DEMO_TOKEN}"},
            status=status.HTTP_401_UNAUTHORIZED,
            headers={"WWW-Authenticate": "Bearer"},
        )
    return Response({"message": "You are in.", "scopes": ["users:read", "users:write"]})


@api_view(["POST"])
def login(request):
    """Trade a username and password for the demo token (password: tracer)."""
    username = request.data.get("username") if isinstance(request.data, dict) else None
    password = request.data.get("password") if isinstance(request.data, dict) else None
    if not username or password != "tracer":
        return Response(
            {"detail": "Wrong username or password. Use any username with the password \"tracer\"."},
            status=status.HTTP_401_UNAUTHORIZED,
        )
    return Response(
        {
            "access_token": DEMO_TOKEN,
            "token_type": "Bearer",
            "expires_in": 3600,
            "user": {"username": username, "role": "editor"},
        }
    )
