from rest_framework.routers import DefaultRouter

from .views import DatasetViewSet, ValidationRunViewSet

router = DefaultRouter()
router.register("datasets", DatasetViewSet, basename="dataset")
router.register("runs", ValidationRunViewSet, basename="run")

urlpatterns = router.urls
