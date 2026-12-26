"""Local Host entrypoint with bounded inputs and no client-provided paths."""

import json
import sys
from fractions import Fraction as Q

from step_deviation import assess
from step_inputs import step_files


def study(data):
    budget = data["budgetPerDirection"]
    ids = data["requestedProtection"]
    if (
        type(budget) is not int
        or not 0 <= budget <= 5000
        or not isinstance(ids, list)
        or len(ids) > 256
    ):
        raise ValueError("invalid STEP budget")

    def value(key):
        s = data[key]
        if (
            not isinstance(s, str)
            or len(s) > 32
            or not s.replace(".", "", 1).isascii()
            or not s.replace(".", "", 1).isdigit()
        ):
            raise ValueError("invalid STEP parameter")
        return Q(s)

    eps, tol = value("accuracyMm"), value("toleranceMm")
    if not 0 < eps <= 1000000 or not 0 <= tol <= 1000000:
        raise ValueError("invalid STEP range")
    with step_files(data) as (before, after):
        return assess(
            before,
            after,
            protected=ids,
            accuracy_mm=eps,
            tolerance_mm=tol,
            budget=budget,
            display=True,
        )


if __name__ == "__main__":
    print(json.dumps(study(json.load(sys.stdin)), allow_nan=False))
