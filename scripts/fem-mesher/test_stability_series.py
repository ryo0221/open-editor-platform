from unittest import TestCase
from check_stability_series import assess
from bulk_stability import onset_window
from bulk_phase import grade_coupon
import numpy as np


def level(n, peak):
    h = [dict(reactionN=v, trialWork=None) for v in [0, peak, peak / 2]]
    for i in [1, 2]:
        h[i]["trialWork"] = dict(
            spectrum=dict(
                positiveCone=i == 1,
                negativeAdmissible=i == 2,
                coneLowerNmm=1 if i == 1 else -1,
                trialNmm=-1,
                kktResidual=0,
                criticalNodes=1,
            )
        )
    return dict(
        settings=dict(path=[[v, 0, 0] for v in range(3)]),
        history=h,
        stabilityWindow=onset_window([0, 1, 2], h),
        peakN=peak,
        size=1 / n,
        points=[0] * n,
        cells=[0] * n,
        mesh=str(n),
        sources=[],
        mesher="test",
        grips=[],
        bonds=[],
    )


class Sensitivity(TestCase):
    def test_touch_is_not_overlap(self):
        rows = [level(i, 2) for i in [1, 2, 3]]
        for i, r in enumerate(rows):
            h = r["history"]
            end = dict(reactionN=0.25, trialWork=None)
            if i == 2:
                h.insert(1, dict(reactionN=1, trialWork=None))
            else:
                h.append(end)
            r["settings"]["path"].append([3, 0, 0])
            r["stabilityWindow"] = onset_window(range(4), h)
        result = assess(rows)
        self.assertFalse(result["windowsOverlap"])
        self.assertIsNone(result["sharedInteriorMm"])

    def test_drift_and_duplicate(self):
        rows = [level(1, 3), level(2, 2), level(3, 2)]
        result = assess(rows)
        self.assertFalse(result["peakWithinTwoPercent"])
        self.assertIsNone(result["unstableFractureN"])
        with self.assertRaises(ValueError):
            assess([rows[0], rows[1], rows[1]])

    def test_stationarity(self):
        rows = [level(i, 2) for i in [1, 2, 3]]
        rows[-1]["history"][1]["trialWork"]["spectrum"]["kktResidual"] = 0.1
        with self.assertRaises(ValueError):
            assess(rows)

    def test_caps_preserve_joint(self):
        from itertools import product

        seed = dict(normal=[1, 0, 0], centerMm=[6, 2, 2], halfWidthMm=0.7)
        x = np.array(list(product(np.arange(33) * 0.5, range(5), range(5))))
        parts = [np.flatnonzero(x[:, 0] <= 8), np.flatnonzero(x[:, 0] >= 8)]
        joint = x[:, 0] == 8
        grade_coupon(x, seed, parts)
        self.assertTrue(np.all(x[joint, 0] == 8))
        self.assertTrue({0, 5.3, 6, 6.7, 8, 16} <= set(x[:, 0]))
        with self.assertRaises(ValueError):
            grade_coupon(x, dict(seed, normal=[1, 1, 0]), parts)
