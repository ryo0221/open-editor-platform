"""Independent construction coordinates and adversarial STEP imports."""

import base64
from fractions import Fraction as Q
from pathlib import Path
import tempfile
import unittest

from test_wall_families import export_fixture
from wall_certificate import load_step
from wall_family import boxes, section_side
from wall_study import study

SADDLE = (
    Path(__file__).resolve().parents[2] / "tests/e2e/fixtures/trimmed-wall/saddle0.step"
).read_bytes()


class Phase(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.path = Path(tmp.name) / "test.step"
        self.req = dict(
            minimumMm=1.5999,
            conversionMm=0,
            numericalMm=1e-7,
            manufacturingMm=0,
            oblique=False,
        )

    def test_offset(self):
        self.path.write_bytes(
            SADDLE.replace(
                b"#207 = ", b"#207 = OFFSET_SURFACE('',#9000,0.,.F.);\n#9000 = "
            )
        )
        r = study(self.path, self.req)
        self.assertEqual(r["status"], "unresolved")
        self.assertIsNone(r["conditionalLowerMm"])
        face = r["unsupportedFace"]
        self.assertEqual(face["surface"], "Geom_OffsetSurface")
        self.assertEqual(len(face["uv"]), 4)
        self.assertIn(f"face {face['face']}", r["unresolved"][0])

    def test_design_intervals(self):
        export_fixture(self.path, rounded=True)
        patches = load_step(self.path)
        # At y=1,z=1 the two sheared vertical arms cut x in
        # (x0+y/4, x0+y/4+1/4). Between them the chord is in stock.
        for x0 in (-5, 1):
            l = Q(x0) + Q(1, 4)
            for start, end, in_void in [
                (l, l + Q(1, 4), True),
                (l - Q(1, 2), l, False),
                (l + Q(1, 4), l + 1, False),
            ]:
                a, b = boxes([[float(x), 1, 1] * 2 for x in (start, end)])
                self.assertEqual(
                    section_side(patches, a, b)["status"],
                    "exterior" if in_void else "material",
                )
        # Rounded slot: on x=-2.5 +/- .05, y=-4.5 the nearest
        # outline edge is >= .45 away, beyond the .18 fillet.
        # The only removed open z interval is (-3.75,-3.25).
        for z, t in [(-4, -3.75), (-3.75, -3.25), (-3.25, -3), (-3.96, -3.8)]:
            a, b = boxes([[-2.55, -4.5, h, -2.45, -4.5, h] for h in (z, t)])
            self.assertEqual(
                section_side(patches, a, b)["status"],
                "exterior" if max(z, -3.75) < min(t, -3.25) else "material",
            )

    def test_step_permutations(self):
        import re

        def permute(m):
            seq = m[2].split(b",")
            order = seq[::-1] if m[1] == b"CLOSED_SHELL" else seq[1:] + seq[:1]
            return m[0].replace(m[2], b",".join(order))

        for kind in (b"CLOSED_SHELL", b"EDGE_LOOP", b"CLOSED_SHELL|EDGE_LOOP"):
            data = re.sub(rb"(" + kind + rb")\('',\(([^)]+)\)\)", permute, SADDLE)
            self.assertNotEqual(data, SADDLE)
            self.path.write_bytes(data)
            r = study(
                self.path, dict(self.req, sourceStep=base64.b64encode(SADDLE).decode())
            )
            self.assertEqual(r["conditionalLowerMm"], 1.5999)
            self.assertEqual(r["proof"]["rootPairs"], 28)
            for row in r["conversionCheck"]["faces"]:
                for w in row["wires"]:
                    self.assertEqual(w["orderStatus"], "matched")

    def test_orientation_and_offset_are_not_permutations(self):
        import cadquery as cq
        from step_match import identical_faces
        from wall_transfer import traced_step

        self.path.write_bytes(SADDLE)
        body, _ = traced_step(self.path)
        faces = body.Faces()
        faces[0] = cq.Face(faces[0].wrapped.Reversed())
        for changed in (cq.Compound.makeCompound(faces), body.translate((1e-9, 0, 0))):
            with self.assertRaises(ValueError):
                identical_faces(body, changed)
