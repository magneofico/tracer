from django.db import models


class Dataset(models.Model):
    """A named collection of records and the rules they must meet."""

    name = models.CharField(max_length=120, unique=True)
    # Fields every record must have, e.g. ["id", "name", "state"]
    required_fields = models.JSONField(default=list)
    # Optional expected types per field, e.g. {"id": "str", "revenue": "number"}
    field_types = models.JSONField(default=dict, blank=True)
    # Share of records (0-100) that must pass before the dataset can be exported
    threshold = models.DecimalField(max_digits=5, decimal_places=2, default=95)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["name"]

    def __str__(self):
        return self.name


class Record(models.Model):
    dataset = models.ForeignKey(Dataset, related_name="records", on_delete=models.CASCADE)
    data = models.JSONField()
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["id"]
        indexes = [models.Index(fields=["dataset", "created_at"])]


class ValidationRun(models.Model):
    """The result of checking every record in a dataset at one point in time."""

    dataset = models.ForeignKey(Dataset, related_name="runs", on_delete=models.CASCADE)
    total = models.PositiveIntegerField()
    passed = models.PositiveIntegerField()
    pass_rate = models.DecimalField(max_digits=5, decimal_places=2)
    gate_passed = models.BooleanField()
    # Counts of each failure reason, e.g. {"missing:name": 3, "type:revenue": 1}
    failures = models.JSONField(default=dict)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["-created_at", "-id"]
        indexes = [models.Index(fields=["dataset", "-created_at"])]
