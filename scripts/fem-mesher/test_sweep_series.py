"""Validation of a spatial series and its nested grip histories."""

import unittest
from sweep_series import schedule


def request(kind):
    spec = dict(
        kind=kind,
        levels=[dict(size=1 / i, minSize=0.25 / i, band=4 + i) for i in (1, 2, 3)],
    )
    if kind == "prism":
        spec["coarseIndices"] = [0, 1, 3]
    else:
        for i, l in enumerate(spec["levels"]):
            l.update(angles=i + 6, core=i + 2, ligament=i + 4)
    return dict(
        assembly=dict(
            bulkPhase=dict(sweepSeries=spec, forceSpectrum=kind == "prism"),
            path=[[x, 0, 0] for x in range(4)],
        )
    )


class Nested(unittest.TestCase):
    def test_specimen_unchanged(self):
        q = request("prism")
        paths, plans = schedule(q)
        self.assertEqual([len(p) for p in paths], [3, 4])
        self.assertEqual(paths[0][2], paths[1][3])
        self.assertEqual(
            [p["assembly"]["bulkPhase"]["sweepMesh"]["band"] for p in plans], [5, 6, 7]
        )
        self.assertNotIn("sweepMesh", q["assembly"]["bulkPhase"])
        for p in plans:
            self.assertNotIn("sweepSeries", p["assembly"]["bulkPhase"])

    def test_non_nested_or_non_refined(self):
        for bad in ([0, 1, 2], [0, 2, 1], [0, 3], [0, True, 3], [1, 2, 3]):
            q = request("prism")
            q["assembly"]["bulkPhase"]["sweepSeries"]["coarseIndices"] = bad
            with self.assertRaises(ValueError):
                schedule(q)
        for key in ("size", "minSize", "band", "core", "angles", "ligament"):
            q = request("sector")
            paths, levels = schedule(q)
            self.assertEqual([len(p) for p in paths], [4])
            spec = q["assembly"]["bulkPhase"]["sweepSeries"]["levels"]
            spec[2][key] = spec[1][key]
            with self.assertRaises(ValueError):
                schedule(q)

    def test_no_injected_data(self):
        for key in ("history", "numericalLimitN", "peakN", "reactions"):
            q = request("prism")
            q["assembly"]["bulkPhase"]["sweepSeries"][key] = 1
            with self.assertRaises(ValueError):
                schedule(q)
