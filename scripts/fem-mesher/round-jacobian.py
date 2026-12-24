"""Compare sampled curved tetrahedron Jacobians to their straight counterparts."""

from pathlib import Path
import hashlib, json, sys
from netgen.occ import OCCGeometry
import ngsolve as n
import numpy as np

n.SetNumThreads(1)
pts = [
    (i / 3, j / 3, k / 3)
    for i in range(4)
    for j in range(4 - i)
    for k in range(4 - i - j)
]
rule = n.IntegrationRule(pts, [1] * len(pts))
jac = n.Det(n.specialcf.JacobianMatrix(3))
for file in sys.argv[1:]:
    path = Path(file)
    for h in [5, 3.5, 2.5]:
        geom = OCCGeometry(file)
        mesh = n.Mesh(OCCGeometry(geom.shape).GenerateMesh(maxh=h, curvaturesafety=1.5))
        mp = mesh.MapToAllElements(rule, n.VOL)
        base = jac(mp).copy()
        mesh.Curve(2)
        ratio = (jac(mp) / base).reshape(-1, len(pts))
        print(
            json.dumps(
                dict(
                    step=path.name,
                    hash=hashlib.sha256(path.read_bytes()).hexdigest(),
                    maxh=h,
                    elements=mesh.ne,
                    minimumRatio=ratio.min(),
                    invalid=int(np.sum(np.min(ratio, axis=1) <= 0)),
                )
            ),
            flush=True,
        )
