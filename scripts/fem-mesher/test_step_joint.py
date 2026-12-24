"""Independent controls for a coincident STEP bond, with no stored model IDs."""

import base64
import hashlib
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
import gmsh


def block(start):
    with tempfile.TemporaryDirectory() as root:
        path = Path(root) / "body.step"
        gmsh.initialize()
        try:
            gmsh.option.setNumber("General.Terminal", 0)
            gmsh.model.occ.addBox(start, 0, 0, 8, 4, 4)
            gmsh.model.occ.synchronize()
            gmsh.write(str(path))
            data = path.read_bytes()
        finally:
            gmsh.finalize()
    return dict(
        hash="sha256:" + hashlib.sha256(data).hexdigest(),
        bytes=base64.b64encode(data).decode(),
    )


class Joint(unittest.TestCase):
    def test_pair(self):
        face = [8, 2, 2, 16]
        req = dict(
            **block(0),
            size=2,
            minSize=1,
            tolerance=1e-9,
            iterations=10000,
            material=dict(youngsModulus=210000, poissonsRatio=0, density=7.85e-9),
            actions=[
                dict(kind="fixed", id="a", owners=[0], faces=[[0, 2, 2, 16]]),
                dict(
                    kind="force",
                    id="b",
                    owners=[1],
                    faces=[[16, 2, 2, 16]],
                    value=[80, 0, 0],
                ),
            ]
        )

        # Three identical local STEPs, two transformed copies, three elastic moduli.
        def part(x, modulus):
            return dict(
                **block(0),
                material=dict(req["material"], youngsModulus=modulus),
                placement=dict(rotation=[1, 0, 0, 0], translation=[x, 4, 4])
            )

        chain = dict(
            req,
            joint=dict(
                **part(8, 105000),
                extra=[part(16, 70000)],
                bonds=[
                    dict(owners=[i, i + 1], faces=[[8 * (i + 1), 2, 2, 16]] * 2)
                    for i in range(2)
                ]
            ),
            actions=[
                req["actions"][0],
                dict(req["actions"][1], owners=[2], faces=[[24, 2, 2, 16]]),
            ],
        )
        for size in [2, 1.5, 1]:
            chain["size"] = size
            proc = subprocess.run(
                [sys.executable, str(Path(__file__).with_name("study-step.py"))],
                input=json.dumps(chain),
                capture_output=True,
                text=True,
                timeout=120,
            )
            self.assertEqual(proc.returncode, 0, proc.stderr)
            r = json.loads(proc.stdout)
            self.assertAlmostEqual(r["disp"], 40 * 6 / 210000, places=9)
            self.assertAlmostEqual(r["reaction"][0], -80, places=6)
            self.assertEqual(len(r["joint"]["peaks"]), 2)
            self.assertEqual(len(r["joint"]["domains"]), 3)
            for domain in r["joint"]["domains"]:
                for stress in domain.values():
                    self.assertAlmostEqual(stress["vm"], 5, places=6)
                    self.assertAlmostEqual(stress["principal"], 5, places=6)
                    self.assertAlmostEqual(stress["minimum"], 0, places=6)
            for peak in r["joint"]["peaks"]:
                for k in ("vm", "principal"):
                    self.assertAlmostEqual(peak[k], 5, places=6)
        for x, owner, target, error in [
            (8, 1, face, None),
            (8.1, 1, face, "one coincident joint required"),
            (7.9, 1, face, "overlapping solids"),
            (8, 0, face, "incorrect load body"),
            (8, 1, [0, 2, 2, 16], "joint faces differ"),
        ]:
            with self.subTest(start=x, owner=owner, target=target):
                req["joint"] = dict(**block(x), faces=[face, target])
                req["actions"][1]["owners"] = [owner]
                p = subprocess.run(
                    [sys.executable, str(Path(__file__).with_name("study-step.py"))],
                    input=json.dumps(req),
                    text=True,
                    capture_output=True,
                    timeout=120,
                )
                if error:
                    self.assertNotEqual(p.returncode, 0)
                    self.assertIn(error, p.stderr)
                else:
                    self.assertEqual(p.returncode, 0, p.stderr)
                    result = json.loads(p.stdout)
                    for metric in ("vm", "principal"):
                        self.assertAlmostEqual(result["joint"][metric], 5, places=6)
                    self.assertAlmostEqual(result["reaction"][0], -80, places=6)


if __name__ == "__main__":
    unittest.main()
