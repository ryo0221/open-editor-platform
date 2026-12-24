import unittest
from bulk_report import sample_damage


class DamageSampling(unittest.TestCase):
    def test_affine_and_shift(self):
        a = dict(
            points=[[0, 0, 0], [1, 0, 0], [0, 1, 0], [0, 0, 1]],
            cells=[[0, 1, 2, 3]],
            history=[dict(damage=[0, 1, 0, 0])],
        )
        b = dict(
            points=a["points"] + [[0.5, 0, 0]],
            cells=[[0, 4, 2, 3], [4, 1, 2, 3]],
            history=[dict(damage=[0, 1, 0, 0, 0.5])],
        )
        for x, y in [(a, b), (b, a)]:
            self.assertAlmostEqual(sample_damage(x, y)["maxRms"], 0)
        b["history"][0]["damage"] = [0, 0, 1, 0, 0]
        self.assertGreater(sample_damage(a, b)["maxRms"], 0.1)
        b["cells"].pop()
        with self.assertRaises(ValueError):
            sample_damage(a, b)
