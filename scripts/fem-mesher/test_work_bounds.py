"""The bounds of the work against beam theory. Gmsh/NGSolve environment."""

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

L, B, H, E = 60.0, 12.0, 8.0, 196000.0
CASES = {
    "tension": ([620, 0, 0], [0, 0, 0]),
    "bend-y": ([0, 0, 0], [0, 6200, 0]),
    "bend-z": ([0, 0, 0], [0, 0, 6200]),
    "shear-y": ([0, 620, 0], [0, 0, 0]),
    "mixed": ([620, 310, 0], [500, 0, 6200]),
}


def solve(data, size=4, nu=0.0, **more):
    request = dict(
        bytes=base64.b64encode(data).decode(),
        hash="sha256:" + hashlib.sha256(data).hexdigest(),
        size=size,
        minSize=0.6 * size,
        material=dict(youngsModulus=E, poissonsRatio=nu, density=7.85e-9),
        displacementOrder=3,
        tolerance=1e-9,
        iterations=10000,
        workBounds=True,
        actions=[
            dict(id="support", kind="fixed", faces=[[0, B / 2, H / 2, B * H]]),
            dict(
                id="load",
                kind="cases",
                faces=[[L, B / 2, H / 2, B * H]],
                cases=[dict(id=k, force=f, moment=m) for k, (f, m) in CASES.items()],
            ),
        ],
    )
    request.update(more)
    done = subprocess.run(
        [sys.executable, Path(__file__).with_name("study-step.py")],
        input=json.dumps(request),
        capture_output=True,
        text=True,
        # One thread for the small dense systems, as the Host runs it.
        env={**os.environ, "OPENBLAS_NUM_THREADS": "1", "OMP_NUM_THREADS": "1"},
    )
    if done.returncode:
        raise ValueError(done.stderr[-2000:])
    row = json.loads(done.stdout)
    return row, {c["id"]: c for c in row["workBounds"]["cases"]}


class WorkBounds(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        with tempfile.TemporaryDirectory() as temp:
            g.initialize()
            g.option.setNumber("General.Terminal", 0)
            try:
                g.model.occ.addBox(0, 0, 0, L, B, H)
                g.model.occ.synchronize()
                path = Path(temp) / "bar.step"
                g.write(str(path))
                cls.data = path.read_bytes()
            finally:
                g.finalize()
        cls.row, cls.by = solve(cls.data)

    def test_exact_solutions(self):
        # Poisson 0: tension and pure bending are exact, and both elements contain them.
        self.assertAlmostEqual(self.row["workBounds"]["volume"], L * B * H, delta=1e-6)
        expected = {
            "tension": 620 * L / (E * B * H),
            "bend-y": 6200 * L / (E * B * H**3 / 12),
            "bend-z": 6200 * L / (E * H * B**3 / 12),
        }
        for key, value in expected.items():
            mean = self.by[key]["mean"]
            self.assertEqual(mean["kind"], "displacement" if key == "tension" else "rotation")
            for bound in mean["bounds"]:
                self.assertAlmostEqual(bound / value, 1, delta=1e-8, msg=key)

    def test_order(self):
        # A coarse mesh has a wide gap, a finer one lies inside it: both hold the same value.
        _, coarse = solve(self.data, size=8, nu=0.3)
        _, fine = solve(self.data, size=4, nu=0.3)
        for key in CASES:
            low, high = coarse[key]["work"]
            inner = fine[key]["work"]
            self.assertLess(low, inner[0], key)
            self.assertLess(inner[0], inner[1], key)
            self.assertLess(inner[1], high, key)
            self.assertLess(high / low - 1, 0.05, key)

    def test_refused(self):
        clamp = dict(id="support", kind="fixed", faces=[[0, B / 2, H / 2, B * H]])
        pull = dict(id="load", kind="force", faces=[[L, B / 2, H / 2, B * H]], value=[620, 0, 0])
        with self.assertRaises(ValueError):
            solve(self.data, actions=[clamp, pull])

    def test_mixed_load_has_no_mean(self):
        self.assertIsNone(self.by["mixed"]["mean"])
        self.assertTrue(np.isfinite(self.by["mixed"]["work"]).all())


if __name__ == "__main__":
    unittest.main()
