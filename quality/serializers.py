from rest_framework import serializers

from .checks import TYPE_CHECKS
from .models import Dataset, Record, ValidationRun


class DatasetSerializer(serializers.ModelSerializer):
    record_count = serializers.IntegerField(read_only=True)

    class Meta:
        model = Dataset
        fields = ["id", "name", "required_fields", "field_types", "threshold", "record_count", "created_at"]

    def validate_required_fields(self, value):
        if not isinstance(value, list) or not all(isinstance(f, str) and f for f in value):
            raise serializers.ValidationError("Must be a list of field names.")
        return value

    def validate_field_types(self, value):
        if not isinstance(value, dict):
            raise serializers.ValidationError("Must be an object of field: type.")
        unknown = sorted(set(value.values()) - set(TYPE_CHECKS))
        if unknown:
            raise serializers.ValidationError(
                f"Unknown types {unknown}. Use one of {sorted(TYPE_CHECKS)}."
            )
        return value

    def validate_threshold(self, value):
        if not 0 <= value <= 100:
            raise serializers.ValidationError("Must be between 0 and 100.")
        return value


class RecordSerializer(serializers.ModelSerializer):
    class Meta:
        model = Record
        fields = ["id", "data", "created_at"]


class ValidationRunSerializer(serializers.ModelSerializer):
    dataset = serializers.SlugRelatedField(slug_field="name", read_only=True)

    class Meta:
        model = ValidationRun
        fields = ["id", "dataset", "total", "passed", "pass_rate", "gate_passed", "failures", "created_at"]
