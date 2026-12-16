from rest_framework import status
from rest_framework.test import APITestCase

from quality.models import Dataset, ValidationRun


class QualityGateApiTests(APITestCase):
    def setUp(self):
        self.dataset = Dataset.objects.create(
            name="businesses", required_fields=["id", "name"], field_types={"id": "str"}, threshold=95
        )
        self.base = f"/api/datasets/{self.dataset.id}"

    def load(self, records):
        return self.client.post(f"{self.base}/records/", records, format="json")

    def test_create_dataset_rejects_unknown_type(self):
        response = self.client.post(
            "/api/datasets/",
            {"name": "x", "required_fields": ["id"], "field_types": {"id": "date"}},
            format="json",
        )
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("field_types", response.data)

    def test_create_dataset_rejects_threshold_over_100(self):
        response = self.client.post(
            "/api/datasets/", {"name": "y", "required_fields": [], "threshold": 101}, format="json"
        )
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)

    def test_bulk_load_and_list_records(self):
        response = self.load([{"id": "1", "name": "A"}, {"id": "2", "name": "B"}])
        self.assertEqual(response.status_code, status.HTTP_201_CREATED)
        self.assertEqual(response.data, {"created": 2})
        listing = self.client.get(f"{self.base}/records/")
        self.assertEqual(listing.data["count"], 2)
        detail = self.client.get(self.base + "/")
        self.assertEqual(detail.data["record_count"], 2)

    def test_single_record_object_is_accepted(self):
        response = self.load({"id": "1", "name": "A"})
        self.assertEqual(response.data, {"created": 1})

    def test_empty_batch_is_rejected(self):
        self.assertEqual(self.load([]).status_code, status.HTTP_400_BAD_REQUEST)

    def test_validate_stores_a_run(self):
        self.load([{"id": "1", "name": "A"}, {"id": 2, "name": ""}])
        response = self.client.post(f"{self.base}/validate/")
        self.assertEqual(response.status_code, status.HTTP_201_CREATED)
        self.assertEqual(response.data["total"], 2)
        self.assertEqual(response.data["passed"], 1)
        self.assertEqual(response.data["pass_rate"], "50.00")
        self.assertFalse(response.data["gate_passed"])
        self.assertEqual(response.data["failures"], {"missing:name": 1, "type:id": 1})
        self.assertEqual(ValidationRun.objects.count(), 1)

    def test_export_requires_a_run(self):
        self.load([{"id": "1", "name": "A"}])
        self.assertEqual(self.client.get(f"{self.base}/export/").status_code, status.HTTP_409_CONFLICT)

    def test_export_blocked_below_threshold(self):
        self.load([{"id": "1", "name": "A"}, {}])
        self.client.post(f"{self.base}/validate/")
        response = self.client.get(f"{self.base}/export/")
        self.assertEqual(response.status_code, status.HTTP_409_CONFLICT)
        self.assertIn("Export blocked", response.data["detail"])

    def test_export_allowed_when_gate_passes(self):
        self.load([{"id": "1", "name": "A"}])
        self.client.post(f"{self.base}/validate/")
        response = self.client.get(f"{self.base}/export/")
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(response.data["count"], 1)

    def test_export_needs_revalidation_after_new_records(self):
        self.load([{"id": "1", "name": "A"}])
        self.client.post(f"{self.base}/validate/")
        self.load([{"id": "2", "name": "B"}])
        response = self.client.get(f"{self.base}/export/")
        self.assertEqual(response.status_code, status.HTTP_409_CONFLICT)
        self.assertIn("Validate again", response.data["detail"])

    def test_runs_filter_by_dataset(self):
        other = Dataset.objects.create(name="other", required_fields=[])
        self.client.post(f"{self.base}/validate/")
        self.client.post(f"/api/datasets/{other.id}/validate/")
        response = self.client.get(f"/api/runs/?dataset={self.dataset.id}")
        self.assertEqual(response.data["count"], 1)
        self.assertEqual(response.data["results"][0]["dataset"], "businesses")
        self.assertEqual(self.client.get("/api/runs/?dataset=abc").data["count"], 0)
