from django.conf import settings
from rest_framework import serializers

from .engine import METHODS


class HeaderPairField(serializers.ListField):
    child = serializers.CharField(allow_blank=True, trim_whitespace=False, max_length=8192)

    def to_internal_value(self, data):
        pair = super().to_internal_value(data)
        if len(pair) != 2:
            raise serializers.ValidationError("Each header must be a [name, value] pair.")
        return pair


class SendSerializer(serializers.Serializer):
    method = serializers.ChoiceField(choices=METHODS)
    url = serializers.CharField(max_length=8192)
    headers = serializers.ListField(child=HeaderPairField(), required=False, default=list, max_length=100)
    body = serializers.CharField(required=False, allow_blank=True, trim_whitespace=False, max_length=1_000_000, default="")
    follow_redirects = serializers.BooleanField(required=False, default=True)
    timeout = serializers.FloatField(required=False, min_value=0.5, default=None, allow_null=True)

    def validate_timeout(self, value):
        limit = settings.TRACER_MAX_TIMEOUT
        return limit if value is None else min(value, limit)


class DemoUserSerializer(serializers.Serializer):
    id = serializers.IntegerField(read_only=True)
    name = serializers.CharField(max_length=80)
    email = serializers.EmailField()
    role = serializers.ChoiceField(choices=["admin", "editor", "viewer"], default="viewer")
