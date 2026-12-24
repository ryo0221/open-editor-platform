import unittest
from front_report import connectivity, compare


class Graph(unittest.TestCase):
    def test_segment_enclosures(self):
        from front_report import directed

        a, b, c = (0, 0, 0), (1, 0, 0), (2, 0, 0)
        self.assertEqual(directed([(a, c)], [(a, b), (b, c)], 0.005), (0, 0))
        lo, hi = directed([(a, c)], [(a, (1, 1, 0)), ((1, 1, 0), c)], 0.005)
        self.assertAlmostEqual(lo, 2**-0.5)
        self.assertGreaterEqual(hi, lo)

    def test_graph(self):
        a, b, c, d = (0, 0, 0), (1, 0, 0), (2, 0, 0), (1, 1, 1)
        self.assertEqual(connectivity([(a, c)]), connectivity([(a, b), (c, b)]))
        self.assertEqual(connectivity([(a, b), (b, d), (d, a)]), [(1, [])])
        self.assertEqual(connectivity([(a, b), (b, c), (b, d)]), [(0, [1, 1, 1, 3])])
        with self.assertRaises(ValueError):
            connectivity([(a, b), (b, a)])

        def row(edges):
            return dict(
                h=1,
                increments=1,
                peak=1,
                work=1,
                history=[
                    dict(displacement=[i, 0, 0], crackFront=edges) for i in (0, 1)
                ],
            )

        split = row([(a, b), ((1.000001, 0, 0), c)])
        result = compare(row([(a, c)]), split)
        self.assertEqual(len(result["connectivityDifferences"]), 2)
        self.assertLess(result["hausdorffMm"][0][1], 0.01)

    def test_reconnected_three_dimensional_branches(self):
        from front_branches import match

        a, b = (0, 0, 0), (1, 1, 1)
        c, d, e, f = (0, 1, 0), (0, 0, 1), (1, 0, 0), (1, 1, 0)
        original = [(a, b), (a, c), (a, d), (b, e), (b, f)]
        swapped = [(a, b), (a, e), (a, d), (b, c), (b, f)]
        self.assertEqual(connectivity(original), connectivity(swapped))
        self.assertFalse(match(original, swapped, 0.01))
        mid = (0.5, 0.5, 0.5)
        self.assertTrue(match(original, original[1:] + [(a, mid), (mid, b)], 0.01))
        self.assertFalse(match(original, original, 3.0))
