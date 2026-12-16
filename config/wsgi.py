"""WSGI entry point, used by gunicorn (Docker) and by Vercel."""

import os

from django.core.wsgi import get_wsgi_application

os.environ.setdefault("DJANGO_SETTINGS_MODULE", "config.settings")

application = get_wsgi_application()

if os.environ.get("VERCEL"):
    # Each Vercel instance starts with an empty /tmp, so create the demo tables on boot.
    from django.core.management import call_command

    call_command("migrate", interactive=False, verbosity=0)

app = application  # the name Vercel looks for
