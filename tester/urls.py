from django.urls import path

from . import demo
from .views import AppView, ArchitectureView, CollectionExportView, CollectionImportView, ParseView, SendView

urlpatterns = [
    path("", AppView.as_view(), name="app"),
    path("architecture/", ArchitectureView.as_view(), name="architecture"),
    path("api/send/", SendView.as_view(), name="send"),
    path("api/parse/", ParseView.as_view(), name="parse"),
    path("api/collection/import/", CollectionImportView.as_view(), name="collection-import"),
    path("api/collection/export/", CollectionExportView.as_view(), name="collection-export"),
    path("demo/login/", demo.login),
    path("demo/users/", demo.users),
    path("demo/users/<int:user_id>/", demo.user_detail),
    path("demo/echo/", demo.echo),
    path("demo/status/<int:code>/", demo.status_code),
    path("demo/delay/<int:ms>/", demo.delay),
    path("demo/secure/", demo.secure),
]
