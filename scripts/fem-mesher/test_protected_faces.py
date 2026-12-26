"""Kernel fixtures also used by the TS consumer contract tests."""

import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

import cadquery as cq
from test_step_deviation import fixtures, panel
from step_deviation import assess


def reports(d):
    fixtures(d)
    for name, faces in {
        "partial": [panel(-4, 0, -4, 4)],
        "overlap": [panel(-4, 1, -4, 4), panel(-1, 4, -4, 4)],
    }.items():
        cq.Compound.makeCompound(faces).exportStep(str(d / name))

    def run(a, b, ids, limit=100, tol="0.5"):
        return assess(
            d / a,
            d / b,
            protected=ids,
            accuracy_mm="0.001",
            tolerance_mm=tol,
            budget=limit,
        )

    return dict(
        below=run("flat", "eighth", [], tol="0.12500000000000001"),
        equal=run("flat", "eighth", [], tol="0.125"),
        above=run("flat", "eighth", [], tol="0.124999999999999999"),
        tenth=run("flat", "tenth", [], tol="0.1"),
        split=run("flat", "split", [1]),
        merge=run("split", "flat", [1, 2]),
        mixed=run("split", "flat", [1]),
        missing=run("flat", "partial", [1]),
        ambiguous=run("flat", "overlap", [1]),
        unknown=run("flat", "split", [2]),
        allowed=run("flat", "boss", []),
        budget=run("flat", "split", [1], 0),
        same=run("split", "split", [1]),
        unsupported=run("flat", "cylinder", [1]),
    )


class Protected(unittest.TestCase):
    def test_kernel(self):
        with TemporaryDirectory() as d:
            data = reports(Path(d))
        for key in ("below", "equal", "above", "tenth"):
            expected = "within" if key in ("below", "equal") else "exceeds"
            self.assertEqual(data[key]["status"], expected)
            for direction in ("forward", "reverse"):
                q = "3602879701896397/36028797018963968" if key == "tenth" else "1/8"
                self.assertEqual(data[key][direction]["intervalExactMm"], [q, q])
        for key in ("split", "merge", "same"):
            r = data[key]
            self.assertEqual(r["status"], "within")
            self.assertEqual(r["regions"]["matches"][0]["kind"], key)
        for key in ("mixed", "missing", "ambiguous", "unknown"):
            r = data[key]
            self.assertEqual(r["status"], "held")
            self.assertIsNone(r["regions"]["allowedAfter"])
            self.assertEqual(
                r["regions"]["matches"][0]["kind"],
                "ambiguous" if key in ("mixed", "ambiguous") else "missing",
            )
        self.assertEqual(data["same"]["regions"]["allowedAfter"], [2])
        self.assertEqual(data["allowed"]["status"], "exceeds")
        self.assertEqual(data["budget"]["reason"], "split budget")
        self.assertEqual(data["unsupported"]["status"], "held")


if __name__ == "__main__":
    with TemporaryDirectory() as d:
        print(json.dumps(reports(Path(d)), allow_nan=False))
