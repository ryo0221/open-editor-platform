"""Cross-language vectors including ties, signed underflow and large ratios."""

from fractions import Fraction as Q
import json
import math
import sys
import unittest

from rational_bounds import outward


def vectors():
    huge = 10**404
    values = [
        Q(0),
        Q(1, 10),
        Q(huge - 1, huge + 1),
        Q(huge + 1, huge - 1),
        Q(huge + 7, 3 * huge + 1),
        Q(2**53 + 1, 2**53),
        Q(2**53 + 3, 2**53),
        Q(1, 2**1075),
        Q(3, 2**1075),
        Q(1, 10**404),
        Q(sys.float_info.min),
        Q(sys.float_info.max),
    ]
    for x in values:
        for v in (x, -x):
            yield [str(v), float(v), outward(v, False), outward(v, True)]


class Bounds(unittest.TestCase):
    def test_tight(self):
        for text, nearest, lo, hi in vectors():
            x = Q(text)
            self.assertTrue(lo <= x <= hi)
            self.assertIn(nearest, (lo, hi))
            self.assertTrue(lo == hi or math.nextafter(lo, math.inf) == hi)


if __name__ == "__main__":
    print(json.dumps(list(vectors()), allow_nan=False))
