"""Imprint one explicitly loaded subrectangle on a verified planar merge."""

from itertools import product


def require(ok):
    if not ok:
        raise ValueError("unsupported pressure patch")


def rectangle(proof):
    corners = {tuple(p) for edge in proof["edges"] for p in edge}
    require(len(corners) == len(proof["edges"]) == 4)
    levels = [sorted(set(col)) for col in zip(*corners)]
    require(
        len(levels) == 3
        and sorted(map(len, levels)) == [1, 2, 2]
        and set(product(*levels)) == corners
    )
    return levels


def partition_pressure(m, solids, faces, actions, check_boundary):
    fixed, load = actions
    carrier = load["pressureCarrier"]
    (patch,) = load["boundaries"]
    require(
        fixed["kind"] == "fixed"
        and "pressureCarrier" not in fixed
        and load["kind"] == "cases"
        and patch["normal"] == carrier["normal"]
    )
    (tag,) = [t for t, s in faces.items() if s.tolist() == carrier["signature"]]
    check_boundary(tag, carrier)
    outer, inner = rectangle(carrier), rectangle(patch)
    require(all(a[0] <= b[0] <= b[-1] <= a[-1] for a, b in zip(outer, inner)))
    require(outer != inner)
    corners = list(product(*inner))
    axis = next(i for i, v in enumerate(inner) if len(v) == 1)
    order = (0, 2, 3, 1) if patch["normal"][axis] == (-1) ** axis else (0, 1, 3, 2)
    points = [m.occ.addPoint(*corners[i]) for i in order]
    lines = [m.occ.addLine(p, q) for p, q in zip(points, points[1:] + points[:1])]
    tool = m.occ.addPlaneSurface([m.occ.addCurveLoop(lines)])
    m.occ.fragment(solids, [(2, tool)])
    m.occ.synchronize()
    parts = m.getEntities(3)
    require(len(parts) == 1 and len(m.getEntities(2)) == len(faces) + 1)
    require(set(m.getBoundary(parts, oriented=False)) == set(m.getEntities(2)))
    return parts
