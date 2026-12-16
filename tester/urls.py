from django.urls import path

from . import demo
from .views import AppView, SendView

urlpatterns = [
    path("", AppView.as_view(), name="app"),
    path("api/send/", SendView.as_view(), name="send"),
    path("demo/users/", demo.users),
    path("demo/users/<int:user_id>/", demo.user_detail),
    path("demo/echo/", demo.echo),
    path("demo/status/<int:code>/", demo.status_code),
    path("demo/delay/<int:ms>/", demo.delay),
    path("demo/secure/", demo.secure),
]
