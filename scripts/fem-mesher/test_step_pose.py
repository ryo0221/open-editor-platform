"""Real STEP controls for placed studies. Run in the Gmsh/NGSolve environment."""

import base64
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
import gmsh as g
import numpy as np


def solve(data, actions, pose=None, refine=False, collar=None):
    request = dict(
        bytes=base64.b64encode(data).decode(),
        hash="sha256:" + hashlib.sha256(data).hexdigest(),
        size=2,
        minSize=0.45 if refine else 1.2,
        refineFixedRim=refine,
        material=dict(youngsModulus=196000, poissonsRatio=0, density=7.85e-9),
        tolerance=1e-9,
        iterations=10000,
        actions=actions,
        compare=True,
    )
    if collar is not None:
        request["collar"] = collar
        request["sweepZ"] = True
    if pose:
        request["placement"] = pose
    return json.loads(
        subprocess.check_output(
            [sys.executable, Path(__file__).with_name("study-step.py")],
            input=json.dumps(request),
            stderr=subprocess.PIPE,
            text=True,
        )
    )


class Pose(unittest.TestCase):
    def test_fixed_bore(self):
        with tempfile.TemporaryDirectory() as temp:
            g.initialize()
            g.option.setNumber("General.Terminal", 0)
            try:
                occ = g.model.occ
                blank = occ.addBox(0, 0, 0, 20, 14, 6)
                hole = occ.addCylinder(6, 7, -1, 0, 0, 8, 3)
                occ.cut([(3, blank)], [(3, hole)])
                occ.synchronize()
                path = Path(temp) / "bore.step"
                g.write(str(path))
                data = path.read_bytes()
            finally:
                g.finalize()
        if folder := os.environ.get("CAD_POSE_DIR"):
            Path(folder).mkdir(parents=True, exist_ok=True)
            (Path(folder) / "bore.step").write_bytes(data)
        result = solve(
            data,
            [
                dict(id="hole", kind="fixed", faces=[[6, 7, 3, 36 * np.pi]]),
                dict(
                    id="load",
                    kind="force",
                    value=[0, 0, -100],
                    faces=[[10, 14, 3, 120]],
                ),
            ],
        )
        for row in [result, *result["trials"]]:
            self.assertNotIn("error", row)
            self.assertEqual(row["mapping"], result["mapping"])
            np.testing.assert_allclose(row["reaction"], [0, 0, 100], atol=1e-5)
            np.testing.assert_allclose(
                np.add(row["appliedMoment"], row["reactionMoment"]), 0, atol=1e-5
            )

    def test_same_area_concentric_supports(self):
        # Coplanar disk and annulus share a centroid and area 4*pi.
        # A groove keeps them separate on the same connected STEP solid.
        with tempfile.TemporaryDirectory() as temp:
            g.initialize()
            try:
                g.option.setNumber("General.Terminal", 0)
                occ = g.model.occ
                body = occ.addCylinder(0, 0, 0, 0, 0, 6, np.sqrt(13))
                outer = occ.addCylinder(0, 0, 4, 0, 0, 3, 3)
                inner = occ.addCylinder(0, 0, 4, 0, 0, 3, 2)
                groove, _ = occ.cut([(3, outer)], [(3, inner)])
                occ.cut([(3, body)], groove)
                occ.synchronize()
                matches = [
                    t
                    for _, t in g.model.getEntities(2)
                    if np.allclose(occ.getCenterOfMass(2, t), [0, 0, 6])
                    and np.isclose(occ.getMass(2, t), 4 * np.pi)
                ]
                self.assertEqual(len(matches), 2)
                path = Path(temp) / "groove.step"
                g.write(str(path))
                data = path.read_bytes()
            finally:
                g.finalize()
        actions = [
            dict(id="ambiguous", kind="fixed", faces=[[0, 0, 6, 4 * np.pi]]),
            dict(
                id="pull",
                kind="force",
                value=[0, 0, -100],
                faces=[[0, 0, 0, 13 * np.pi]],
            ),
        ]
        with self.assertRaises(subprocess.CalledProcessError) as error:
            solve(data, actions)
        self.assertIn("missing or ambiguous face", error.exception.stderr)

    def test_changed_bore_reselection(self):
        self.check_seat(4.5, False)

    def test_thin_seat_reselection(self):
        self.check_seat(3.25, True)

    def test_stepped_collar(self):
        self.check_seat(4.5, False, collar=50000)

    def check_seat(self, radius, refine, collar=None):
        with tempfile.TemporaryDirectory() as temp:
            g.initialize()
            try:
                g.option.setNumber("General.Terminal", 0)
                occ = g.model.occ
                blank = occ.addBox(0, 0, 0, 20, 14, 6)
                path = Path(temp) / "plate.step"
                occ.synchronize()
                g.write(str(path))
                solid = path.read_bytes()
                bore = occ.addCylinder(6, 7, -1, 0, 0, 8, 3)
                seat = occ.addCylinder(6, 7, 3, 0, 0, 4, radius)
                occ.cut([(3, blank)], [(3, bore), (3, seat)])
                occ.synchronize()
                g.write(str(path))
                stepped = path.read_bytes()
            finally:
                g.finalize()
            loads = [
                dict(id="hole", kind="fixed", faces=[[6, 7, 3, 36 * np.pi]]),
                dict(
                    id="load",
                    kind="force",
                    value=[0, 0, -100],
                    faces=[[10, 14, 3, 120]],
                ),
            ]
            for data in (solid, stepped):
                with self.assertRaises(subprocess.CalledProcessError) as error:
                    solve(data, loads)
                self.assertIn("missing or ambiguous face", error.exception.stderr)
            loads[0]["faces"] = [
                [6, 7, 1.5, 18 * np.pi],
                [6, 7, 4.5, 6 * radius * np.pi],
            ]
            settings = Path(temp) / "loads.json"
            settings.write_text(json.dumps(loads))
            restored = json.loads(settings.read_text())
            self.assertEqual(restored, loads)
            result = solve(path.read_bytes(), restored, refine=refine, collar=collar)
            self.assertIn("mapping", result)
            for row in [result, *result["trials"]]:
                if collar is not None:
                    spans = sorted(row["collarSpans"].values())
                    np.testing.assert_allclose(spans, [[0, 3], [3, 6]], atol=1e-5)
                if refine and "error" in row:
                    self.assertNotIn("vm", row)
                    print(
                        "held modified seat", row["limit"], row["shear"], row["error"]
                    )
                    continue
                self.assertEqual(row["mapping"], result["mapping"])
                np.testing.assert_allclose(row["reaction"], [0, 0, 100], atol=1e-5)
                np.testing.assert_allclose(
                    np.add(row["appliedMoment"], row["reactionMoment"]), 0, atol=1e-5
                )

    def test_side_load(self):
        with tempfile.TemporaryDirectory() as temp:
            g.initialize()
            g.option.setNumber("General.Terminal", 0)
            try:
                g.model.occ.addBox(0, 0, 0, 12, 8, 6)
                g.model.occ.synchronize()
                path = Path(temp) / "side.step"
                g.write(str(path))
                data = path.read_bytes()
            finally:
                g.finalize()
        if folder := os.environ.get("CAD_POSE_DIR"):
            Path(folder).mkdir(parents=True, exist_ok=True)
            (Path(folder) / "side.step").write_bytes(data)
        cases = []
        # Rotate around Z, then translate by [20,10,5] mm.
        for force, base, tip, pose in [
            ([0, 90, 0], [6, 0, 3, 72], [6, 8, 3, 72], None),
            (
                [-90, 0, 0],
                [20, 16, 8, 72],
                [12, 16, 8, 72],
                dict(rotation=[0, 0, 2**-0.5, 2**-0.5], translation=[20, 10, 5]),
            ),
        ]:
            result = solve(
                data,
                [
                    dict(id="base", kind="fixed", faces=[base]),
                    dict(id="pull", kind="force", value=force, faces=[tip]),
                ],
                pose,
            )
            rows = [result, *result["trials"]]
            for row in rows:
                self.assertNotIn("error", row)
                np.testing.assert_allclose(row["reaction"], -np.array(force), atol=1e-6)
                np.testing.assert_allclose(
                    row["appliedMoment"], np.cross(tip[:3], force), atol=1e-6
                )
                np.testing.assert_allclose(
                    row["reactionMoment"], -np.cross(tip[:3], force), atol=1e-6
                )
            self.assertAlmostEqual(result["vm"], 1.25, places=5)
            self.assertAlmostEqual(result["disp"], 10 / 196000, places=9)
            cases.append([[r["vm"], r["trace"][4], r["disp"]] for r in rows])
        np.testing.assert_allclose(*cases, rtol=1e-7)


if __name__ == "__main__":
    unittest.main()
