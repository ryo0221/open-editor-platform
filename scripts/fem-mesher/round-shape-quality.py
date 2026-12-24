"""Recheck all native Netgen corner tetrahedra in the rounded fixtures."""

from netgen.occ import OCCGeometry
import ngsolve as n
import numpy as np
import sys, json, hashlib
from pathlib import Path
from itertools import combinations

n.SetNumThreads(1)


def quality(mesh):
    xyz = np.array([v.point for v in mesh.vertices])
    t = xyz[np.array([[v.nr for v in el.vertices] for el in mesh.Elements()])]
    edges = t[:, 1:] - t[:, :1]
    det = np.abs(np.linalg.det(edges))
    a, b, c = edges.transpose(1, 0, 2)
    faces = np.stack(
        [np.cross(b - a, c - a), np.cross(c, b), np.cross(a, c), np.cross(b, a)], axis=1
    )
    areas = np.linalg.norm(faces, axis=2)
    normals = faces / areas[:, :, None]
    centers = np.linalg.solve(edges, ((edges**2).sum(axis=2) / 2)[:, :, None])[:, :, 0]
    radius = 3 * det / (areas.sum(axis=1) * np.linalg.norm(centers, axis=1))
    cos = np.maximum.reduce(
        [
            -(normals[:, i] * normals[:, j]).sum(axis=1)
            for i, j in combinations(range(4), 2)
        ]
    )
    angle = np.degrees(np.arccos(np.clip(cos, -1, 1)))
    return dict(
        minRadius=radius.min(),
        minAngle=angle.min(),
        below=int(np.sum(~((radius >= 0.05) & (angle >= 2)))),
    )


for arg in sys.argv[1:]:
    if arg == "--refine":
        continue
    path = Path(arg)
    for curvature in ([1.5] if path.stem.startswith("multi1") else [1, 1.5]):
        for h in ([1.75] if "--refine" in sys.argv else [5, 3.5, 2.5]):
            if "--refine" in sys.argv and curvature != 1:
                continue
            geom = OCCGeometry(arg)
            mesh = n.Mesh(
                OCCGeometry(geom.shape).GenerateMesh(maxh=h, curvaturesafety=curvature)
            )
            print(
                json.dumps(
                    dict(
                        step=path.name,
                        hash=hashlib.sha256(path.read_bytes()).hexdigest(),
                        curvature=curvature,
                        maxh=h,
                        elements=mesh.ne,
                        **quality(mesh)
                    )
                ),
                flush=True,
            )
