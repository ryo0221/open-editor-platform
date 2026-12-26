"""Run with an output directory to generate the editor's real STEP pairs."""

import base64
from hashlib import sha256
from pathlib import Path
import sys
import tempfile
import unittest
import os
from unittest.mock import patch

import cadquery as cq
from pair_study import study


def fixtures(folder):
    folder.mkdir(exist_ok=True)

    def stepped(x):
        return cq.Solid.makeBox(x, 12, 8).fuse(
            cq.Solid.makeBox(42 - x, 12, 5, (x, 0, 0))
        )

    for name, solid in {
        "prism": cq.Solid.makeBox(32, 8, 6),
        "prismAfter": cq.Solid.makeBox(32, 4, 6).fuse(
            cq.Solid.makeBox(32, 4, 6, (0, 4, 0))
        ),
        "shoulder": stepped(18),
        "shoulderAfter": stepped(19),
    }.items():
        solid.exportStep(str(folder / (name + ".step")))


def request(before, after):
    files = {"before": before, "after": after}
    return dict(
        **{k: base64.b64encode(v).decode() for k, v in files.items()},
        inputs={k: "sha256:" + sha256(v).hexdigest() for k, v in files.items()},
        editor=dict(
            placement=dict(rotation=[0, 0, 0, 1], translation=[2, 3, 1]),
            material=dict(
                model="linear-elastic-isotropic",
                youngsModulus=210000,
                poissonsRatio=0,
                density=7.85e-9,
            ),
            strength=dict(
                yieldMPa=230,
                tensileMPa=410,
                required=2,
                applicable=False,
                source="fixture",
                conditions="room temperature",
            ),
            actions=[
                dict(kind="fixed", id="base", faces=[[2, 7, 4, 48]]),
                dict(
                    kind="force", id="pull", value=[500, 0, 0], faces=[[34, 7, 4, 48]]
                ),
            ],
        )
    )


class Intake(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        temp = tempfile.TemporaryDirectory()
        cls.addClassCleanup(temp.cleanup)
        cls.d = Path(temp.name)
        fixtures(cls.d)
        cls.base = (cls.d / "prism.step").read_bytes()

    def test_parts(self):
        for key, vols in (("prism", [1536, 1536]), ("shoulder", [3168, 3204])):
            data = request(
                *[(self.d / (key + s + ".step")).read_bytes() for s in ("", "After")]
            )
            missing = self.d / "absent-control"
            with patch.dict(os.environ, CAD_CONTROL_DIR=str(missing)):
                out = study(data)
            self.assertFalse(missing.exists())
            self.assertEqual(out["status"], "loaded", out)
            self.assertEqual(
                [round(v["volumeMm3"]) for v in out["solids"].values()], vols
            )
            self.assertEqual(out["inputs"], data["inputs"])

    def test_reject(self):
        for k in ("material", "placement", "actions", "strength"):
            data = request(self.base, self.base)
            del data["editor"][k]
            self.assertEqual(study(data), dict(status="held", reason=f"missing {k}"))
        for change in (
            dict(path="/tmp/bar.step"),
            dict(before="bad"),
            dict(inputs=dict(before="", after="")),
        ):
            out = study(request(self.base, self.base) | change)
            self.assertEqual(out["status"], "held")
            self.assertTrue(out["reason"])
        mm = b"SI_UNIT(.MILLI.,.METRE.)"
        self.assertIn(mm, self.base)
        self.assertEqual(
            study(request(self.base, self.base.replace(mm, b"SI_UNIT($,.METRE.)")))[
                "status"
            ],
            "held",
        )

    def test_not_single(self):
        box = cq.Solid.makeBox(10, 10, 10)
        for shape in [
            box.Faces()[0],
            cq.Compound.makeCompound([box, box.translate((30, 0, 0))]),
            cq.Compound.makeCompound([box, box.Faces()[0].translate((30, 0, 0))]),
        ]:
            path = self.d / "bad.step"
            shape.exportStep(str(path))
            out = study(request(self.base, path.read_bytes()))
            self.assertEqual(out["status"], "held", out)
            self.assertEqual(out["side"], "after")


if __name__ == "__main__":
    fixtures(Path(sys.argv[1]))
