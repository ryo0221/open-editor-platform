import unittest
from test_contact_field import coupled_series


class CoupledGate(unittest.TestCase):
    def report(self, h, gap=-0.01):
        points = [[0, y, z, 0.02] for y in [-0.8, 0.8] for z in [-0.8, 0.8]]
        points.append([0, 0, 0, gap])
        layer = dict(sizeMm=h, kn=100, elasticCores=dict(sizeMm=2 * h, reportGap=True))
        patch = dict(complete=True, areaMm2=1, integratedPressureN=1, pressureL2MPaMm=1)
        surface = dict(sites=[1], gapSamples=points, deformedPatch=patch)
        return dict(
            settings=dict(surfaceLayer=layer),
            sources=[dict(material=dict(E=180))],
            history=[dict(pose=[0, 0, 0, 0], pairs=[dict(surfaceLayer=surface)])],
        )

    def test_both_intervals_and_metadata(self):
        levels = [self.report(i) for i in [3, 2, 1]]
        self.assertTrue(coupled_series(levels)["lastTwoWithinTwoPercent"])
        levels[0] = self.report(3, -0.015)
        self.assertFalse(coupled_series(levels)["lastTwoWithinTwoPercent"])
        levels[1]["sources"][0]["material"]["E"] = 181
        with self.assertRaises(ValueError):
            coupled_series(levels)

    def test_missing_samples(self):
        levels = [self.report(i) for i in [3, 2, 1]]
        levels[2]["history"][0]["pairs"][0]["surfaceLayer"]["gapSamples"] = []
        with self.assertRaises(ValueError):
            coupled_series(levels)
