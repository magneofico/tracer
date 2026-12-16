"""
Record-level quality checks, kept free of Django so they are easy to test.

A record fails when a required field is missing or empty (completeness),
or a field has the wrong type (schema conformity).
"""
from collections import Counter
from decimal import ROUND_HALF_UP, Decimal

TYPE_CHECKS = {
    "str": lambda v: isinstance(v, str),
    "int": lambda v: isinstance(v, int) and not isinstance(v, bool),
    "number": lambda v: isinstance(v, (int, float)) and not isinstance(v, bool),
    "bool": lambda v: isinstance(v, bool),
}


def record_problems(data, required_fields, field_types):
    """Return the list of reasons one record fails; empty means it passes."""
    if not isinstance(data, dict):
        return ["not_an_object"]

    problems = []
    for field in required_fields:
        value = data.get(field)
        if value is None or (isinstance(value, str) and not value.strip()):
            problems.append(f"missing:{field}")

    for field, type_name in field_types.items():
        if field in data and data[field] is not None:
            check = TYPE_CHECKS.get(type_name)
            if check and not check(data[field]):
                problems.append(f"type:{field}")
    return problems


def evaluate(records, required_fields, field_types, threshold):
    """Check every record and decide whether the dataset passes its gate."""
    failures = Counter()
    passed = 0
    total = 0
    for data in records:
        total += 1
        problems = record_problems(data, required_fields, field_types)
        if problems:
            failures.update(problems)
        else:
            passed += 1

    rate = Decimal(0) if total == 0 else Decimal(passed * 100) / Decimal(total)
    rate = rate.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
    return {
        "total": total,
        "passed": passed,
        "pass_rate": rate,
        # An empty dataset never passes: there is nothing to trust yet.
        "gate_passed": total > 0 and rate >= Decimal(threshold),
        "failures": dict(failures.most_common()),
    }
