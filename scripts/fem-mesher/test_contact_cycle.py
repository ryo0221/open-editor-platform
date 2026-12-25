"""Rigid-arm Coulomb reference for the two 8 x 4 x 4 mm STEP bars.

Before solving: allow 1% of the corresponding peak (including zeros), 1%
of peak work for energy closure, 2% for both successive mesh differences.
The interface is much softer than the arms. These are synthetic inputs.
"""

import unittest
import numpy as np
from test_assembly import run


def cycle(h):
    # (normal travel, tangent travel, exact elastic tangent extension, slip)
    path = (
        np.array(
            [
                [-1, 0, 0, 0],
                [-1, 0.2, 0.2, 0],
                [-1, 0.4, 0.4, 0],
                [-1, 2, 0.4, 1.6],
                [-1, 1.6, 0, 1.6],
                [0, 1.6, 0, 1.6],
                [1, 1.6, 0, 1.6],
                [0, 1.6, 0, 1.6],
                [-1, 1.6, 0, 1.6],
            ]
        )
        * 0.001
    )
    law = dict(law="friction", kn=10, kt=5, mu=0.2, gap=0)
    data = run(h, law, [[x, y, 0] for x, y in path[:, :2]])
    errors = []
    for row, (x, _, extension, slip) in zip(data["history"], path, strict=True):
        pressure = 10 * min(x, 0)
        tangent = 5 * extension
        force = 16 * np.array([pressure, tangent, 0])
        loss = 16 * 0.002 * slip
        stored = 8 * (pressure**2 / 10 + tangent**2 / 5)
        opening = np.array(row["opening"])
        errors.append(
            [
                np.max(abs(np.array(row["normalMPa"]) - pressure)) / 0.01,
                np.max(abs(np.minimum(opening, 0) - min(x, 0))) / 0.001,
                abs(row["force"][1] - force[1]) / 0.032,
                np.max(abs(np.maximum(opening, 0) - max(x, 0))) / 0.001,
                np.max(abs(row["reaction"] + force)) / 0.16,
                abs(row["externalWork"] - stored - loss) / 0.0001376,
                abs(row["frictionWork"] - loss) / 0.0001376,
                abs(
                    row["externalWork"]
                    - row["frictionWork"]
                    - row["bulkEnergy"]
                    - row["interfaceEnergy"]
                )
                / 0.0001376,
            ]
        )
    return np.array(errors)


class ContactCycle(unittest.TestCase):
    def test_cycle(self):
        errors = np.array([cycle(h) for h in (2, 1.5, 1)])
        print("peak-normalized errors", errors.max(axis=1))
        self.assertLess(errors.max(), 0.01)
        # By triangle inequality, bound the actual inter-mesh differences
        # using both errors relative to the same uniform reference. Taking
        # the difference of absolute errors would hide sign reversals.
        self.assertLess((errors[1:] + errors[:-1]).max(), 0.02)
