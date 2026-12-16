from django.urls import path
from rest_framework.routers import DefaultRouter

from .views import CheckView, DatasetViewSet, ValidationRunViewSet

router = DefaultRouter()
router.register("datasets", DatasetViewSet, basename="dataset")
router.register("runs", ValidationRunViewSet, basename="run")

urlpatterns = [path("check/", CheckView.as_view(), name="check"), *router.urls]
