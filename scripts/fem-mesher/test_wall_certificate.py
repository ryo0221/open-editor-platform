import unittest
from fractions import Fraction as Q
from wall_certificate import Patch, certify


def patch(z, reverse, weight=1):
    # Quadratic trough along U, ruled along V. Middle pole controls the
    # unsampled interior. All four corners stay at z=1.
    net = []
    for x, height, w in [(0, 1, 1), (1, z, weight), (2, 1, 1)]:
        net.append([(Q(x * w), Q(y * w), Q(height * w), Q(w)) for y in (0, 1)])
    return Patch(net, 1, reverse)


class Bounds(unittest.TestCase):
    def test_hidden_thin_spot(self):
        # Center height 3/4. A corner-only test would pass 0.8.
        top = patch(Q(1, 2), False)
        base = Patch(
            [[(Q(x), Q(y), Q(0), Q(1)) for y in (0, 1)] for x in (0, 2)], 2, True
        )
        self.assertEqual(certify([top, base], 0.74)["status"], "certified")
        self.assertEqual(certify([top, base], 0.8)["status"], "unresolved")
        weighted = patch(Q(1, 2), False, 2)
        self.assertEqual(certify([weighted, base], 0.7)["status"], "unresolved")
        self.assertEqual(certify([weighted, base], 0.65)["status"], "certified")
        self.assertEqual(certify([top, base], 0.74, budget=1)["status"], "unresolved")


if __name__ == "__main__":
    unittest.main()
