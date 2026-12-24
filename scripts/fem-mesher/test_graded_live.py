"""Input and mesh isolation checks for the optional NGSolve endpoint."""

import importlib
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

live = importlib.import_module("graded-live")


class PinnedStudy(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        for suffix, radius in [("", 1), ("-offset", 1.01)]:
            path = self.root / ("double0" + suffix + ".step")
            path.write_text("fixture" + suffix)
            metadata = dict(
                radius=radius, compensationRadius=3, sha256=live.digest(path)
            )
            (self.root / ("double" + suffix + ".json")).write_text(json.dumps(metadata))
        self.pin = "sha256:" + live.digest(self.root / "double0.step")

    def test_reject_unknown_or_out_of_range_before_assembly(self):
        for index in [True, -1, 6, 0.1, "1"]:
            with self.assertRaises(ValueError):
                live.run(self.root, dict(step=self.pin, index=index), self.root)
        with self.assertRaises(ValueError):
            live.run(self.root, dict(step="unknown", index=0), self.root)

    def test_refuse_modified_comparison_step(self):
        (self.root / "double0-offset.step").write_text("changed")
        with self.assertRaisesRegex(ValueError, "STEP"):
            live.run(self.root, dict(step=self.pin, index=3), self.root)

    def test_cache_never_supplies_a_displacement(self):
        size = live.SIZES["double0"][0]
        mesh = self.root / f"double0{size}.msh"
        mesh.write_text("first")
        record = dict(sha256=live.digest(mesh), stepHash=self.pin[7:])
        mesh.with_suffix(".audit.json").write_text(json.dumps(record))
        with patch.dict(os.environ, CAD_GRADED_MESHES=str(self.root)), patch.object(
            live, "solve"
        ) as solve, patch.object(
            live, "audit_mesh", return_value={"maxMm": 0}
        ), patch.object(
            live, "level", return_value={}
        ):
            for _ in range(2):
                live.run(self.root, dict(step=self.pin, index=0), self.root)
            self.assertEqual(solve.call_count, 2)
            mesh.write_text("changed")
            with self.assertRaisesRegex(ValueError, "cache"):
                live.run(self.root, dict(step=self.pin, index=0), self.root)
            self.assertEqual(solve.call_count, 2)


if __name__ == "__main__":
    unittest.main()
