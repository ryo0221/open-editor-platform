"""Trim a benchmark's free plane without changing its load or support faces."""

import sys, math
import cadquery as cq

source, target, delta = sys.argv[1:]
d = float(delta)
if not 0 < d <= 0.3:
    raise ValueError("setback")
s = cq.importers.importStep(source).solids().val()
cut = s.cut(cq.Solid.makeBox(22, 1 + d, 8, (-1, -1, -1)))
cq.exporters.export(cut, target)
result = cq.importers.importStep(target).solids().vals()
if (
    len(result) != 1
    or not result[0].isValid()
    or abs(s.Volume() - result[0].Volume() - 120 * d) > 1e-6
):
    raise ValueError("setback volume")
for center, area in [((6, 7, 3), 36 * math.pi), ((10, 14, 3), 120), ((10, d, 3), 120)]:
    if (
        sum(
            math.dist(f.Center().toTuple(), center) < 1e-6
            and abs(f.Area() - area) < 1e-6
            for f in result[0].Faces()
        )
        != 1
    ):
        raise ValueError("target")
