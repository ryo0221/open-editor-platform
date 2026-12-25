import importlib, json, tempfile, unittest
from pathlib import Path
import cadquery as cq

prepare = importlib.import_module("split-step").prepare


restore = importlib.import_module("split-step").restore


class Split(unittest.TestCase):
    def test_mixed(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            box = cq.Workplane().box(2, 4, 6).val()
            plate = cq.Workplane().box(2, 4, 6).faces(">Z").val().translate((0, 0, 4))
            source = root / "mixed.step"
            cq.Compound.makeCompound(
                [box, plate, plate.translate((6, 0, 0))]
            ).exportStep(str(source))
            with self.assertRaises(ValueError):
                prepare(source, root / "missing")
            with self.assertRaises(ValueError):
                prepare(source, root / "overlap", 10, 0)
            for name in ("first", "again"):
                prepare(source, root / name, 0.5, 1)
            a, b = [
                json.loads((root / name / "parts.json").read_text())["parts"]
                for name in ("first", "again")
            ]
            self.assertEqual([p["id"] for p in a], [p["id"] for p in b])
            self.assertEqual([p["thicknessMm"] for p in a], [None, 0.5, 0.5])
            for p, v in zip(a, [48, 4, 4], strict=True):
                self.assertAlmostEqual(p["volumeMm3"], v)

            params = {
                p["id"]: dict(thicknessMm=0.25 * i, offsetMm=-i / 2)
                for i, p in enumerate(a)
                if i
            }
            prepare(source, root / "custom", settings=params)
            restored = json.loads((root / "custom" / "parts.json").read_text())["parts"]
            for i, p in enumerate(restored[1:], 1):
                self.assertAlmostEqual(p["volumeMm3"], 2 * i)
                self.assertEqual(p["offsetMm"], -i / 2)
            with self.assertRaises(ValueError):
                prepare(source, root / "wrong", settings=dict(params, stale={}))
            self.assertFalse((root / "wrong").exists())
            manifest = root / "custom" / "parts.json"
            restore(source, root / "reload", manifest)
            restore(source, root / "resave", root / "reload" / "parts.json")
            saved = json.loads((root / "resave" / "parts.json").read_text())["parts"]
            for old, new in zip(restored, saved, strict=True):
                for key in (
                    "id",
                    "kind",
                    "thicknessMm",
                    "offsetMm",
                    "centerMm",
                    "volumeMm3",
                ):
                    self.assertEqual(old[key], new[key])
            forged = json.loads(manifest.read_text())
            forged["parts"][2]["offsetMm"] += 0.2
            manifest.write_text(json.dumps(forged))
            with self.assertRaisesRegex(ValueError, "placement"):
                restore(source, root / "stale", manifest)
            self.assertFalse((root / "stale").exists())
            (root / "custom" / "body-1.step").write_text("changed")
            with self.assertRaisesRegex(ValueError, "saved STEP"):
                restore(source, root / "stale", manifest)

    def test_split(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            box = cq.Workplane().box(2, 4, 6).val()
            source = root / "blocks.step"
            cq.Compound.makeCompound([box, box.translate((12, 0, 0))]).exportStep(
                str(source)
            )
            prepare(source, root / "solids")
            bodies = json.loads((root / "solids" / "parts.json").read_text())["parts"]
            self.assertEqual(len(bodies), 2)
            self.assertNotEqual(bodies[0]["id"], bodies[1]["id"])
            self.assertAlmostEqual(max(b["centerMm"][0] for b in bodies), 12)
            face = root / "plate.step"
            cq.Workplane().box(2, 4, 6).faces(">Z").val().exportStep(str(face))
            prepare(face, root / "plate", 0.5, 1)
            plate = json.loads((root / "plate" / "parts.json").read_text())["parts"][0]
            self.assertAlmostEqual(plate["volumeMm3"], 4)
            self.assertAlmostEqual(abs(plate["centerMm"][2] - 3), 1)


if __name__ == "__main__":
    unittest.main()
