"""Distance of prescribed rolling-ball tangencies from the actual trimmed faces.

The interval bounds the input to the distance calculation. OCCT's part of
the estimate is numerical, not an interval proof of the global minimum.
"""

from collections import defaultdict
from math import dist, isfinite, ulp
from OCP.BRepExtrema import BRepExtrema_DistShapeShape
from OCP.BRep import BRep_Tool
from OCP.BRepBuilderAPI import BRepBuilderAPI_MakeVertex
from OCP.gp import gp_Pnt
from corner_bound import target
from curved_corner import solve, unit, vector


def nearest(point, face):
    vertex = BRepBuilderAPI_MakeVertex(gp_Pnt(*point)).Vertex()
    query = BRepExtrema_DistShapeShape(vertex, face.wrapped, 1e-8)
    if not query.IsDone() or not query.NbSolution():
        raise ValueError("unresolved face projection")
    witness = query.PointOnShape2(1).Coord()
    value = query.Value()
    residual = abs(dist(point, witness) - value)
    tol = max(
        BRep_Tool.Tolerance_s(x.wrapped)
        for x in [face, *face.Edges(), *face.Vertices()]
    )
    return witness, value, residual + tol + 1e-8


def inspect(inside, incident, radius):
    faces = list(dict.fromkeys(f for pair in incident.values() for f in pair))
    ids = {f: i for i, f in enumerate(faces)}
    corners = defaultdict(list)
    for edge in inside:
        for vertex in edge.Vertices():
            corners[vertex].append(edge)
    rows = []
    for vertex, edges in corners.items():
        if len(edges) < 3:
            continue
        supports = sorted(
            {f for e in edges for f in incident[e]},
            key=lambda f: (f.geomType() != "PLANE", ids[f]),
        )
        row = dict(
            vertexMm=vertex.toTuple(),
            sourceFaces=[ids[f] for f in supports],
            status="unresolved",
            contacts=[],
        )
        rows.append(row)
        if len(edges) != 3 or len(supports) != 3:
            continue
        try:
            if all(f.geomType() == "PLANE" for f in supports):
                center = target(supports, radius)
                normals = [unit(vector(f.normalAt().toTuple())) for f in supports]
            else:
                solution = solve(supports, vertex, radius)
                if not solution:
                    continue
                center, normals = solution
            if center is None:
                continue
            row["centerMm"] = [float(x.mid) for x in center]
            for face, n in zip(supports, normals, strict=True):
                foot = [x - radius * y for x, y in zip(center, n)]
                point = [float(x.mid) for x in foot]
                # Distance to a closed set is 1-Lipschitz.
                delta = sum(float(x.delta) + ulp(q) for x, q in zip(foot, point))
                if not isfinite(delta) or delta > 1e-3:
                    raise ValueError("uncertain tangent")
                witness, gap, estimate = nearest(point, face)
                err = delta + estimate
                if not isfinite(gap + err):
                    raise ValueError("invalid projection")
                row["contacts"].append(
                    dict(
                        faceIndex=ids[face],
                        pointMm=point,
                        trimPointMm=witness,
                        shortageMm=gap,
                        uncertaintyMm=err,
                        outside=gap > err,
                    )
                )
            row["status"] = (
                "outside-trim"
                if any(p["outside"] for p in row["contacts"])
                else "within-estimate"
            )
        except (RuntimeError, ArithmeticError, ValueError):
            continue
    return rows
