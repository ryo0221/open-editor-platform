"""Post-peak convergence must not be inferred from the rising branch."""

import unittest
from unittest.mock import patch
from bulk_report import force_convergence


def series(forces):
    return [
        dict(
            size=1 / i,
            minSize=0.5 / i,
            mesh=str(i),
            points=[0] * i,
            mesher="same",
            sources=[dict(material="m", hash="a")],
            settings=dict(path=[[j, 0, 0] for j in range(len(forces))]),
            peakN=max(forces),
            history=[dict(reactionN=x) for x in forces],
        )
        for i in (1, 2, 3)
    ]


class PostPeak(unittest.TestCase):
    def test_requires_descent_and_increasing_travel(self):
        for forces in ([0, 1, 2], [0, 2, 2]):
            with self.assertRaisesRegex(ValueError, "post-peak"):
                force_convergence(series(forces))
        models = series([0, 2, 1])
        for m in models:
            m["settings"]["path"][-1] = [0, 0, 0]
        with self.assertRaisesRegex(ValueError, "grip"):
            force_convergence(models)

    @patch(
        "bulk_report.compare",
        side_effect=lambda a, b: dict(
            relativePeakChange=0, historyDifferences=dict(reactionN=0.01)
        ),
    )
    def test_reports_small_tail_separately(self, compare):
        models = series([0, 2, 0.02])
        models[0]["history"][-1]["reactionN"] = 0.04
        tail = force_convergence(models)["comparisons"][0]["postPeak"]
        self.assertEqual(tail["relativeToFinePeak"], 0.01)
        self.assertEqual(tail["maxPointwiseRelative"], 1)
        self.assertEqual(
            tail["failedStations"],
            [dict(index=2, travelMm=2.0, coarseN=0.04, fineN=0.02, relative=1.0)],
        )
        self.assertFalse(force_convergence(models)["lastTwoWithinTwoPercent"])
        models = series([0, 2, 0])
        self.assertTrue(force_convergence(models)["lastTwoWithinTwoPercent"])
        models[0]["history"][-1]["reactionN"] = 1e-15
        result = force_convergence(models)
        self.assertFalse(result["lastTwoWithinTwoPercent"])
        self.assertIsNone(result["comparisons"][0]["pointwise"]["relative"][-1])
        self.assertIsNone(
            result["comparisons"][0]["postPeak"]["failedStations"][0]["relative"]
        )

    @patch("bulk_report.compare", side_effect=lambda a, b: dict(relativePeakChange=0))
    def test_actual_directional_refinement(self, compare):
        from itertools import product

        models = series([0, 2, 1])
        for n, r in enumerate(models, 2):
            r["settings"]["bulkPhase"] = dict(
                fitCaps=True,
                alignedBoxes=True,
                axialSizeMm=1 / n,
                seeds=[dict(normal=[0, 1, 0])],
                lengthMm=1,
            )
            grid = [i / n for i in range(n + 1)]
            r["points"] = list(product(grid, repeat=3))
        result = force_convergence(models)
        self.assertTrue(result["lastTwoWithinTwoPercent"])
        self.assertEqual(result["comparisons"][1]["grids"][1]["divisions"], [4, 4, 4])
        models[-1]["settings"]["bulkPhase"]["lengthMm"] = 2
        with self.assertRaisesRegex(ValueError, "same bulk"):
            force_convergence(models)
        models[-1]["settings"]["bulkPhase"]["lengthMm"] = 1
        models[-1]["points"] = list(product(grid, [0, 1 / 3, 2 / 3, 1], grid))
        with self.assertRaisesRegex(ValueError, "three directions"):
            force_convergence(models)
        # More planes but the largest gap grew from 1/3 to 1/2.
        models[-1]["points"] = list(product(grid, [0, 1 / 8, 1 / 4, 1 / 2, 1], grid))
        with self.assertRaisesRegex(ValueError, "three directions"):
            force_convergence(models)

    def test_perfect_bond_preserves_ownership(self):
        from bulk_report import bonded_interfaces

        def pair(owners, faces):
            return bonded_interfaces(
                dict(
                    settings=dict(bulkPhase=dict(bonded=True)),
                    bonds=[dict(owners=owners, faces=faces)],
                )
            )

        original = pair([0, 1], [[1], [2]])
        self.assertEqual(original, pair([1, 0], [[2], [1]]))
        self.assertNotEqual(original, pair([1, 0], [[1], [2]]))
