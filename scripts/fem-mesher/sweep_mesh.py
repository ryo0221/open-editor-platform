"""Conforming X sweeps for a straight stack. Verify each volume by OCC intersection."""

import math


def stack(m, solids, size, axis=0):
    occ = m.occ

    def faces(part):
        return [tag for _, tag in m.getBoundary([part], oriented=False)]

    def check(condition):
        if not condition:
            raise ValueError("X sweep requires a prismatic stack in axial order")

    first = solids[0]

    def left(s):
        return min(occ.getCenterOfMass(2, t)[axis] for t in faces(s))

    x = left(first)
    start = [
        (2, t) for t in faces(first) if abs(occ.getCenterOfMass(2, t)[axis] - x) < 1e-8
    ]
    check(len(start) == 1 and m.getType(*start[0]) == "Plane")
    base = occ.copy(start)
    out = []
    for part in solids:
        v = occ.getMass(*part)
        length = v / occ.getMass(*base[0])
        check(abs(left(part) - x) < 1e-7 and 0 < length <= 200 * size)
        direction = [0, 0, 0]
        direction[axis] = length
        sweep = occ.extrude(
            base,
            *direction,
            numElements=[math.ceil(length / (size * (0.4 if axis == 0 else 0.75)))]
        )
        base = sweep[:1]
        body = sweep[1]
        check(body[0] == 3)
        common, _ = occ.intersect(occ.copy([part]), occ.copy([body]))
        check(len(common) == 1 and common[0][0] == 3)
        check(
            abs(occ.getMass(*common[0]) - v) < 1e-8 * v
            and abs(occ.getMass(*body) - v) < 1e-8 * v
        )
        occ.remove(common, recursive=True)
        out.append(body)
        x += length
    occ.remove(solids, recursive=True)
    occ.synchronize()
    check(set(m.getEntities(3)) == set(out))
    return out
