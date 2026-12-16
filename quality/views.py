from django.db import transaction
from django.db.models import Count
from rest_framework import mixins, status, viewsets
from rest_framework.decorators import action
from rest_framework.response import Response
from rest_framework.views import APIView

from .checks import evaluate, record_problems
from .models import Dataset, Record, ValidationRun
from .serializers import CheckSerializer, DatasetSerializer, RecordSerializer, ValidationRunSerializer

MAX_BATCH = 5000


class DatasetViewSet(viewsets.ModelViewSet):
    """CRUD for datasets, plus loading records and running the quality gate."""

    serializer_class = DatasetSerializer

    def get_queryset(self):
        return Dataset.objects.annotate(record_count=Count("records"))

    @action(detail=True, methods=["get", "post"])
    def records(self, request, pk=None):
        dataset = self.get_object()

        if request.method == "GET":
            page = self.paginate_queryset(dataset.records.all())
            return self.get_paginated_response(RecordSerializer(page, many=True).data)

        # POST accepts one record object or a list of them.
        payload = request.data if isinstance(request.data, list) else [request.data]
        if not payload:
            return Response({"detail": "Send at least one record."}, status=status.HTTP_400_BAD_REQUEST)
        if len(payload) > MAX_BATCH:
            return Response(
                {"detail": f"Send at most {MAX_BATCH} records per request."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        with transaction.atomic():
            created = Record.objects.bulk_create([Record(dataset=dataset, data=item) for item in payload])
        return Response({"created": len(created)}, status=status.HTTP_201_CREATED)

    @action(detail=True, methods=["post"])
    def validate(self, request, pk=None):
        """Check every record now and store the result as a validation run."""
        dataset = self.get_object()
        records = dataset.records.values_list("data", flat=True).iterator()
        result = evaluate(records, dataset.required_fields, dataset.field_types, dataset.threshold)
        run = ValidationRun.objects.create(dataset=dataset, **result)
        return Response(ValidationRunSerializer(run).data, status=status.HTTP_201_CREATED)

    @action(detail=True, methods=["get"])
    def export(self, request, pk=None):
        """Return the records only if the latest validation run passed the gate."""
        dataset = self.get_object()
        latest = dataset.runs.first()
        if latest is None:
            return Response(
                {"detail": "Run validation before exporting."}, status=status.HTTP_409_CONFLICT
            )
        newer_records = dataset.records.filter(created_at__gt=latest.created_at).exists()
        if newer_records:
            return Response(
                {"detail": "Records changed since the last run. Validate again."},
                status=status.HTTP_409_CONFLICT,
            )
        if not latest.gate_passed:
            return Response(
                {
                    "detail": f"Export blocked: pass rate {latest.pass_rate}% is below {dataset.threshold}%.",
                    "run": ValidationRunSerializer(latest).data,
                },
                status=status.HTTP_409_CONFLICT,
            )
        page = self.paginate_queryset(dataset.records.all())
        return self.get_paginated_response(RecordSerializer(page, many=True).data)


class ValidationRunViewSet(mixins.ListModelMixin, mixins.RetrieveModelMixin, viewsets.GenericViewSet):
    """Read-only history of validation runs. Filter with ?dataset=<id>."""

    serializer_class = ValidationRunSerializer

    def get_queryset(self):
        runs = ValidationRun.objects.select_related("dataset")
        dataset_id = self.request.query_params.get("dataset")
        if dataset_id:
            runs = runs.filter(dataset_id=dataset_id) if dataset_id.isdigit() else runs.none()
        return runs


class CheckView(APIView):
    """
    POST rules and records, get the gate result back. Nothing is saved,
    so this is what the playground on the home page calls.
    """

    authentication_classes = []

    def post(self, request):
        serializer = CheckSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        rules = serializer.validated_data
        records = rules["records"]
        result = evaluate(records, rules["required_fields"], rules["field_types"], rules["threshold"])
        result["threshold"] = rules["threshold"]
        result["records"] = [
            {"index": i, "problems": record_problems(r, rules["required_fields"], rules["field_types"])}
            for i, r in enumerate(records)
        ]
        return Response(result)
