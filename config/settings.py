"""
Settings for Tracer, an API client built on Django.

Tracer keeps nothing on the server (history, collections and environments live in the
browser), so it runs without a database. Everything that changes between machines
comes from environment variables.
"""
import os
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent.parent

SECRET_KEY = os.environ.get("DJANGO_SECRET_KEY", "dev-only-not-secret")
DEBUG = os.environ.get("DJANGO_DEBUG", "1") == "1"
ALLOWED_HOSTS = os.environ.get("DJANGO_ALLOWED_HOSTS", "localhost,127.0.0.1,.vercel.app").split(",")

INSTALLED_APPS = [
    "django.contrib.staticfiles",
    "rest_framework",
    "tester",
]

MIDDLEWARE = [
    "django.middleware.security.SecurityMiddleware",
    "whitenoise.middleware.WhiteNoiseMiddleware",
    "django.middleware.common.CommonMiddleware",
    "django.middleware.clickjacking.XFrameOptionsMiddleware",
]

ROOT_URLCONF = "config.urls"

TEMPLATES = [
    {
        "BACKEND": "django.template.backends.django.DjangoTemplates",
        "DIRS": [],
        "APP_DIRS": True,
        "OPTIONS": {"context_processors": ["django.template.context_processors.request"]},
    },
]

WSGI_APPLICATION = "config.wsgi.application"

DATABASES = {}

CACHES = {"default": {"BACKEND": "django.core.cache.backends.locmem.LocMemCache"}}

LANGUAGE_CODE = "en-us"
TIME_ZONE = "UTC"
USE_I18N = False
USE_TZ = True

STATIC_URL = "static/"
STATIC_ROOT = BASE_DIR / "staticfiles"
STORAGES = {
    "default": {"BACKEND": "django.core.files.storage.FileSystemStorage"},
    "staticfiles": {"BACKEND": "whitenoise.storage.CompressedStaticFilesStorage"},
}
# Serve static files straight from the apps, so no collectstatic step is needed on Vercel.
WHITENOISE_USE_FINDERS = True

REST_FRAMEWORK = {
    "DEFAULT_AUTHENTICATION_CLASSES": [],
    "DEFAULT_PERMISSION_CLASSES": ["rest_framework.permissions.AllowAny"],
    "DEFAULT_RENDERER_CLASSES": ["rest_framework.renderers.JSONRenderer"],
    "UNAUTHENTICATED_USER": None,
}

# --- Tracer ---------------------------------------------------------------
# Block requests to private, loopback and link-local addresses (SSRF protection).
# On by default in production; off with DJANGO_DEBUG=1 so localhost works in development.
TRACER_BLOCK_PRIVATE = os.environ.get("TRACER_BLOCK_PRIVATE", "0" if DEBUG else "1") == "1"
TRACER_MAX_TIMEOUT = float(os.environ.get("TRACER_MAX_TIMEOUT", "9"))
TRACER_MAX_RESPONSE_BYTES = int(os.environ.get("TRACER_MAX_RESPONSE_BYTES", str(5 * 1024 * 1024)))
TRACER_RATE_LIMIT_PER_MINUTE = int(os.environ.get("TRACER_RATE_LIMIT_PER_MINUTE", "60"))

ON_VERCEL = bool(os.environ.get("VERCEL"))

# Hardening for production (DJANGO_DEBUG=0)
if not DEBUG:
    if SECRET_KEY == "dev-only-not-secret":
        raise RuntimeError("Set DJANGO_SECRET_KEY when DJANGO_DEBUG=0.")
    SECURE_PROXY_SSL_HEADER = ("HTTP_X_FORWARDED_PROTO", "https")
    # Vercel already redirects to HTTPS at the edge
    SECURE_SSL_REDIRECT = os.environ.get("DJANGO_SSL_REDIRECT", "0" if ON_VERCEL else "1") == "1"
    SECURE_HSTS_SECONDS = 3600
    SECURE_CONTENT_TYPE_NOSNIFF = True
    SECURE_REFERRER_POLICY = "same-origin"
