from django.contrib import admin

from .models import Dataset, Record, ValidationRun


@admin.register(Dataset)
class DatasetAdmin(admin.ModelAdmin):
    list_display = ["name", "threshold", "created_at"]
    search_fields = ["name"]


@admin.register(Record)
class RecordAdmin(admin.ModelAdmin):
    list_display = ["id", "dataset", "created_at"]
    list_filter = ["dataset"]


@admin.register(ValidationRun)
class ValidationRunAdmin(admin.ModelAdmin):
    list_display = ["dataset", "total", "passed", "pass_rate", "gate_passed", "created_at"]
    list_filter = ["dataset", "gate_passed"]
    readonly_fields = ["failures"]
