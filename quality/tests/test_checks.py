from decimal import Decimal

from django.test import SimpleTestCase

from quality.checks import evaluate, record_problems


class RecordProblemsTests(SimpleTestCase):
    def test_complete_record_passes(self):
        self.assertEqual(record_problems({"id": "1", "name": "Acme"}, ["id", "name"], {}), [])

    def test_missing_and_blank_fields_fail(self):
        problems = record_problems({"id": "1", "name": "  "}, ["id", "name", "state"], {})
        self.assertEqual(problems, ["missing:name", "missing:state"])

    def test_wrong_type_fails(self):
        problems = record_problems({"revenue": "100"}, [], {"revenue": "number"})
        self.assertEqual(problems, ["type:revenue"])

    def test_bool_is_not_a_number(self):
        self.assertEqual(record_problems({"n": True}, [], {"n": "number"}), ["type:n"])

    def test_non_object_fails(self):
        self.assertEqual(record_problems(["a"], ["id"], {}), ["not_an_object"])


class EvaluateTests(SimpleTestCase):
    def test_gate_passes_at_threshold(self):
        records = [{"id": str(i)} for i in range(19)] + [{}]
        result = evaluate(records, ["id"], {}, Decimal(95))
        self.assertEqual(result["pass_rate"], Decimal("95.00"))
        self.assertTrue(result["gate_passed"])
        self.assertEqual(result["failures"], {"missing:id": 1})

    def test_gate_blocks_below_threshold(self):
        records = [{"id": "1"}, {}]
        self.assertFalse(evaluate(records, ["id"], {}, Decimal(95))["gate_passed"])

    def test_empty_dataset_never_passes(self):
        result = evaluate([], ["id"], {}, Decimal(0))
        self.assertEqual(result["total"], 0)
        self.assertFalse(result["gate_passed"])
