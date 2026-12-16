from django.urls import include, path

urlpatterns = [
    path("", include("tester.urls")),
]
