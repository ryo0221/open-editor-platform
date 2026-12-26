"""Load cases against beam theory and against solving each one alone. Gmsh/NGSolve environment."""

import base64
import hashlib
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest import mock
import gmsh as g
import numpy as np
import load_cases

L, B, H, E = 60.0, 12.0, 8.0, 196000.0
CASES = {
    "tension": ([620, 0, 0], [0, 0, 0]),
    "bend-y": ([0, 0, 0], [0, 6200, 0]),
    "bend-z": ([0, 0, 0], [0, 0, 6200]),
    "torsion": ([0, 0, 0], [6200, 0, 0]),
    "shear-y": ([0, 620, 0], [0, 0, 0]),
    "mixed": ([620, 310, 0], [500, 0, 6200]),
}


def solve(data, cases, **more):
    request = dict(
        bytes=base64.b64encode(data).decode(),
        hash="sha256:" + hashlib.sha256(data).hexdigest(),
        size=4,
        minSize=2.4,
        material=dict(youngsModulus=E, poissonsRatio=0, density=7.85e-9),
        displacementOrder=3,
        tolerance=1e-9,
        iterations=10000,
        actions=[
            dict(id="support", kind="fixed", faces=[[0, B / 2, H / 2, B * H]]),
            dict(
                id="load",
                kind="cases",
                faces=[[L, B / 2, H / 2, B * H]],
                cases=[dict(id=k, force=f, moment=m) for k, (f, m) in cases.items()],
            ),
        ],
    )
    request.update(more)
    return subprocess.run(
        [sys.executable, Path(__file__).with_name("study-step.py")],
        input=json.dumps(request),
        capture_output=True,
        text=True,
    )


class Cpus(unittest.TestCase):
    def test_where_affinity_is_known(self):
        with mock.patch.object(load_cases.os, "sched_getaffinity", lambda _: {0, 3}, create=True):
            self.assertEqual(load_cases.usable_cpus(), 2)

    def test_where_it_is_not(self):
        for error in (AttributeError, OSError):
            with mock.patch.object(
                load_cases.os, "sched_getaffinity", side_effect=error, create=True
            ):
                for count, usable in ((6, 6), (None, 1)):
                    with mock.patch.object(load_cases.os, "cpu_count", return_value=count):
                        self.assertEqual(load_cases.usable_cpus(), usable)


class LoadCases(unittest.TestCase):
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
        cls.row = json.loads(solve(cls.data, CASES).stdout)
        cls.by = {c["id"]: c for c in cls.row["cases"]}

    def test_resultants(self):
        self.assertEqual([c["id"] for c in self.row["cases"]], list(CASES))
        centre = np.array([L, B / 2, H / 2])
        for key, (force, moment) in CASES.items():
            c = self.by[key]
            scale = max(np.linalg.norm(force) * L, np.linalg.norm(moment))
            about = np.array(c["appliedMoment"]) - np.cross(centre, force)
            self.assertLess(np.linalg.norm(np.subtract(c["applied"], force)), 1e-9 * scale, key)
            self.assertLess(np.linalg.norm(about - moment), 1e-9 * scale, key)
            self.assertLess(np.linalg.norm(np.add(c["applied"], c["reaction"])), 1e-6 * scale)

    def test_beam_theory(self):
        # Poisson 0: tension and pure bending are exact solutions with the end held flat.
        self.assertAlmostEqual(self.by["tension"]["vm"], 620 / (B * H), delta=1e-6)
        self.assertAlmostEqual(self.by["tension"]["disp"], 620 * L / (E * B * H), delta=1e-9)
        for key, wide, deep in (("bend-y", B, H), ("bend-z", H, B)):
            c, inertia = self.by[key], wide * deep**3 / 12
            stress = 6200 * deep / 2 / inertia
            self.assertAlmostEqual(c["trace"][4] / stress, 1, delta=1e-6)
            self.assertAlmostEqual(c["trace"][5] / -stress, 1, delta=1e-6)
            bent = 6200 * L**2 / (2 * E * inertia)
            along = 6200 * deep / 2 * L / (E * inertia)
            self.assertAlmostEqual(c["disp"] / np.hypot(bent, along), 1, delta=1e-4)

    def test_same_as_alone(self):
        for key in ("bend-z", "mixed"):
            alone = json.loads(solve(self.data, {key: CASES[key]}).stdout)
            self.assertEqual(alone["mesh"], self.row["mesh"])
            for name in ("vm", "disp"):
                self.assertAlmostEqual(alone["cases"][0][name] / self.by[key][name], 1, delta=1e-10)

    def test_one_skin(self):
        row = json.loads(solve(self.data, CASES, displaySurface=True).stdout)
        skin = row["skin"]
        self.assertFalse([c["id"] for c in row["cases"] if "surface" in c])
        self.assertEqual(list(skin["cases"]), list(CASES))
        faces = len(skin["owners"])
        self.assertEqual(len(skin["nodes"]), 18 * faces)
        for key, values in skin["cases"].items():
            self.assertEqual(
                [len(values[k]) for k in ("displacement", "mises", "principal")],
                [18 * faces, 6 * faces, 6 * faces],
            )
            # Peaks lie on the skin of a bar; its samples are coarser than those of the peak.
            self.assertAlmostEqual(max(values["mises"]) / self.by[key]["vm"], 1, delta=0.05)
            moved = np.linalg.norm(np.reshape(values["displacement"], (-1, 3)), axis=1).max()
            self.assertAlmostEqual(moved / self.by[key]["disp"], 1, delta=1e-5)

    def test_peak_at_clamp(self):
        # A transverse load bends the bar most at its clamped end, where stress has no limit.
        edge = self.by["shear-y"]["edges"]["mises"]
        self.assertEqual(edge["kind"], "clamp")
        self.assertLess(edge["distanceMm"], 1e-6)
        self.assertAlmostEqual(edge["angleDeg"], 90, delta=1e-6)
        self.assertTrue(1 < self.by["shear-y"]["trace"][3] < 4 * 3)

    def test_refused(self):
        for cases in ({}, {"zero": ([0, 0, 0], [0, 0, 0])}, {"nan": ([float("nan"), 0, 0], [0, 0, 0])}):
            self.assertNotEqual(solve(self.data, cases).returncode, 0)


class SingularEdges(unittest.TestCase):
    def test_step_corner(self):
        """An L shape folds in along one edge; a tenth of a millimetre off it is measured."""
        from graded import read
        from peak_edges import nearest, singular_edges

        with tempfile.TemporaryDirectory() as temp:
            g.initialize()
            g.option.setNumber("General.Terminal", 0)
            try:
                occ = g.model.occ
                occ.cut([(3, occ.addBox(0, 0, 0, 10, 10, 4))], [(3, occ.addBox(5, 5, -1, 6, 6, 6))])
                occ.synchronize()
                g.option.setNumber("Mesh.MeshSizeMax", 3)
                g.option.setNumber("Mesh.MshFileVersion", 2.2)
                for _, t in g.model.getEntities(2):
                    g.model.addPhysicalGroup(2, [t])
                g.model.addPhysicalGroup(3, [t for _, t in g.model.getEntities(3)])
                g.model.mesh.generate(3)
                g.model.mesh.setOrder(2)
                path = Path(temp) / "l.msh"
                g.write(str(path))
            finally:
                g.finalize()
            edges = singular_edges(path, *read(path), fixed=set())
        self.assertTrue(np.allclose(edges[0][:, :, :2], 5))
        at = nearest(edges, np.array([4.9, 5, 2]))
        self.assertEqual(at["kind"], "re-entrant")
        self.assertAlmostEqual(at["angleDeg"], 270, delta=1e-6)
        self.assertAlmostEqual(at["distanceMm"], 0.1, delta=1e-9)


if __name__ == "__main__":
    unittest.main()
