"""Kernel fixtures also used by the TS consumer contract tests."""

import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

import cadquery as cq
from test_step_deviation import fixtures, panel
from deviation_fixtures import identity_fixtures
from step_deviation import assess


def reports(d):
    fixtures(d)
    from test_pair_study import fixtures as solids

    solids(d)
    identity_fixtures(d)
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
        mixedSpline=run("double", "single", [1]),
        duplicateSource=run("double", "single", [1, 2]),
        duplicateTarget=run("single", "double", [1]),
        duplicateBoth=run("double", "double", [2]),
        degree10=run("degree10", "degree10", [1]),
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
        prism=run("prism.step", "prismAfter.step", [1, 2]),
        shoulder=run("shoulder.step", "shoulderAfter.step", [1, 10], tol="1"),
        bossWithin=run("flat", "boss", [], tol="1"),
        allowed=run("flat", "boss", []),
        budget=run("flat", "split", [1], 0),
        same=run("split", "split", [1]),
        unsupported=run("flat", "cylinder", [1]),
    )


class Protected(unittest.TestCase):
    def test_identity_is_independent_of_order_and_support_type(self):
        from protected_faces import protection
        from step_deviation import read
        from step_match import proven_face_pairs

        with TemporaryDirectory() as folder:
            d = Path(folder)
            identity_fixtures(d)
            target = read(d / "degree10")
            spline = target[0].Faces()[0]
            for z in (0, 1):
                plane = panel(0, 1, 0, 1, z)
                for order in ([spline, plane], [plane, spline]):
                    cq.Compound.makeCompound(order).exportStep(str(d / "mixed"))
                    source = read(d / "mixed")
                    ids = [
                        i
                        for i, face in enumerate(source[0].Faces(), 1)
                        if face.geomType() == "BSPLINE"
                    ]
                    self.assertEqual(len(ids), 1)
                    exact = set(proven_face_pairs(source[0], target[0]))
                    r = protection((source, target), ids, exact)
                    self.assertEqual(r["verified"], z == 1)
                    self.assertEqual(
                        r["matches"][0]["kind"], "same" if z else "ambiguous"
                    )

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
