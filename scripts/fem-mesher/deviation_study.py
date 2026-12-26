"""Local Host entrypoint with bounded inputs and no client-provided paths."""

import base64
import json
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
from fractions import Fraction as Q

from step_deviation import assess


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
    with TemporaryDirectory() as folder:
        before, after = [
            Path(folder) / (side + ".step") for side in ("before", "after")
        ]
        for path in (before, after):
            path.write_bytes(base64.b64decode(data[path.stem], validate=True))
        result = assess(
            before,
            after,
            protected=ids,
            accuracy_mm=eps,
            tolerance_mm=tol,
            budget=budget,
            display=True,
        )
        if result["inputs"] != data["inputs"]:
            raise ValueError("STEP mismatch")
        return result


if __name__ == "__main__":
    print(json.dumps(study(json.load(sys.stdin)), allow_nan=False))
