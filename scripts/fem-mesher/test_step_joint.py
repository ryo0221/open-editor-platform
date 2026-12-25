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
    def test_signed_and_individually_supported(self):
        # With nu=0 and twice the stiffness under twice the transverse
        # traction, both supported bars have exactly the same interface motion.
        mat = dict(youngsModulus=105000, poissonsRatio=0, density=7.85e-9)
        pair = dict(
            **block(0),
            material=mat,
            joint=dict(
                **block(8),
                material=dict(mat, youngsModulus=210000),
                faces=[[8, 2, 2, 16]] * 2,
            ),
            iterations=10000,
            tolerance=1e-10,
        )
        for load in (-500, 500, None):
            if load:
                actions = [
                    dict(kind="fixed", id="a", owners=[0], faces=[[0, 2, 2, 16]]),
                    dict(
                        kind="force",
                        id="b",
                        owners=[1],
                        faces=[[16, 2, 2, 16]],
                        value=[load, 0, 0],
                    ),
                ]
                axis, total, expected, stress = (
                    0,
                    load,
                    500 / 16 * 8 * (1 / 105000 + 1 / 210000),
                    [500 / 16] * 2,
                )
            else:
                actions = []
                for i in range(2):
                    actions.extend(
                        [
                            dict(
                                kind="fixed",
                                id=f"a{i}",
                                owners=[i],
                                faces=[[4 + 8 * i, 0, 2, 32]],
                            ),
                            dict(
                                kind="force",
                                id=f"b{i}",
                                owners=[i],
                                faces=[[4 + 8 * i, 4, 2, 32]],
                                value=[0, 250 * (i + 1), 0],
                            ),
                        ]
                    )
                axis, total, expected, stress = (
                    1,
                    750,
                    4 * 250 / 32 / 105000,
                    [250 / 32, 500 / 32],
                )
            for h in (2, 1.5, 1):
                with self.subTest(load=load, h=h):
                    result = json.loads(
                        subprocess.check_output(
                            [
                                sys.executable,
                                str(Path(__file__).with_name("study-step.py")),
                            ],
                            input=json.dumps(
                                dict(pair, size=h, minSize=h / 2, actions=actions)
                            ),
                            text=True,
                            timeout=120,
                        )
                    )
                    self.assertAlmostEqual(result["reaction"][axis], -total, places=5)
                    self.assertAlmostEqual(result["disp"], expected, places=8)
                    peak = result["joint"]["peaks"][0]
                    self.assertAlmostEqual(peak["normalMPa"] * 16, load or 0, places=5)
                    self.assertAlmostEqual(peak["shearMPa"], 0, places=5)
                    resultant = peak["resultant"]
                    self.assertAlmostEqual(resultant["areaMm2"], 16)
                    self.assertLess(resultant["displacementJumpMm"], 1e-10)
                    self.assertLess(resultant["tractionImbalanceN"], 1e-6)
                    for owner, force in zip(
                        resultant["owners"], resultant["forceN"], strict=True
                    ):
                        self.assertAlmostEqual(
                            force[0], (-1 if owner else 1) * (load or 0), places=5
                        )
                    for domain, vm in zip(
                        result["joint"]["domains"], stress, strict=True
                    ):
                        for value in domain.values():
                            self.assertAlmostEqual(value["vm"], vm, places=5)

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
            ],
        )

        # Three identical local STEPs, two transformed copies, three elastic moduli.
        def part(x, modulus):
            return dict(
                **block(0),
                material=dict(req["material"], youngsModulus=modulus),
                placement=dict(rotation=[1, 0, 0, 0], translation=[x, 4, 4]),
            )

        chain = dict(
            req,
            joint=dict(
                **part(8, 105000),
                extra=[part(16, 70000)],
                bonds=[
                    dict(owners=[i, i + 1], faces=[[8 * (i + 1), 2, 2, 16]] * 2)
                    for i in range(2)
                ],
            ),
            actions=[
                req["actions"][0],
                dict(req["actions"][1], owners=[2], faces=[[24, 2, 2, 16]]),
            ],
        )
        # Exact uniform tractions put initiation anywhere on the weaker plane.
        # Export only when requested for the editor's independent debond test.
        from os import environ

        series = []

        def record(h, normal, shear, peaks):
            fields = ("normalMPa", "shearMPa", "normalPoint", "shearPoint")
            series.append(
                dict(
                    h=h,
                    normal=normal,
                    shear=shear,
                    peaks=[{key: peak[key] for key in fields} for peak in peaks],
                )
            )

        for size in [2, 1.5, 1]:
            chain["size"] = size
            chain["compare"] = size == 2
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
            record(size, 5, 0, r["joint"]["peaks"])
            self.assertEqual(len(r["joint"]["domains"]), 3)
            for domain in r["joint"]["domains"]:
                for stress in domain.values():
                    self.assertAlmostEqual(stress["vm"], 5, places=6)
                    self.assertAlmostEqual(stress["principal"], 5, places=6)
                    self.assertAlmostEqual(stress["minimum"], 0, places=6)
            if size == 2:
                self.assertEqual(len(r["trials"]), 4)
                for trial in r["trials"]:
                    self.assertNotIn("error", trial)
                    self.assertEqual(trial["joint"]["nodes"], r["joint"]["nodes"])
                    self.assertAlmostEqual(trial["reaction"][0], -80, places=6)
            for peak in r["joint"]["peaks"]:
                self.assertAlmostEqual(peak["normalMPa"], 5, places=6)
                self.assertAlmostEqual(peak["shearMPa"], 0, places=6)
                for k in ("vm", "principal"):
                    self.assertAlmostEqual(peak[k], 5, places=6)
        # For nu=0, u_x=sigma*x/E and u_y=2*tau*x/E (piecewise
        # integrated with continuous offsets) solve the bonded problem exactly.
        for normal, shear in [(0, 4), (3, 4), (-3, 4)]:
            for h in (2, 1.5, 1):
                actions = [
                    chain["actions"][0],
                    dict(chain["actions"][1], value=[normal * 16, shear * 16, 0]),
                ]
                for i in range(3):
                    for side in (-1, 1):
                        actions.append(
                            dict(
                                id=f"side{i}_{side}",
                                kind="force",
                                owners=[i],
                                faces=[[8 * i + 4, 2 + 2 * side, 2, 32]],
                                value=[side * 32 * shear, 0, 0],
                            )
                        )
                data = dict(chain, size=h, actions=actions, compare=False)
                result = json.loads(
                    subprocess.check_output(
                        [
                            sys.executable,
                            str(Path(__file__).with_name("study-step.py")),
                        ],
                        input=json.dumps(data),
                        text=True,
                        timeout=120,
                    )
                )
                record(h, normal, shear, result["joint"]["peaks"])
                for i, peak in enumerate(result["joint"]["peaks"]):
                    self.assertAlmostEqual(peak["normalMPa"], normal, places=5)
                    self.assertAlmostEqual(peak["shearMPa"], shear, places=5)
                    resultant = peak["resultant"]
                    self.assertLess(resultant["displacementJumpMm"], 1e-10)
                    self.assertLess(resultant["tractionImbalanceN"], 1e-6)
                    for owner, force in zip(
                        resultant["owners"], resultant["forceN"], strict=True
                    ):
                        sign = 1 if owner == i else -1
                        for actual, expected in zip(
                            force, (normal, shear, 0), strict=True
                        ):
                            self.assertAlmostEqual(
                                actual, sign * 16 * expected, places=5
                            )
                    self.assertAlmostEqual(peak["shearPoint"][0], 8 * (i + 1), places=5)
        if destination := environ.get("CAD_DEBOND_SERIES"):
            Path(destination).write_text(json.dumps(series, indent=2) + "\n")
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
