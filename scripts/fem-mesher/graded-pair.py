"""Transport the boundary of the two rounded box fixtures to an equal-connectivity R trial."""

import sys
from pathlib import Path
import numpy as np
from graded import check, profile


def match(root, part, src, target):
    r, c = profile(root, part, "")
    R, C = profile(root, part, "-offset")
    L, A = {"multi0": (15, 7.5), "double0": (25, 5)}[part]
    x, t = check(src)[:2]
    lines = src.read_text().splitlines()
    ids = (
        np.unique(
            np.array(
                [
                    l.split()[-6:]
                    for l in lines[lines.index("$Elements") + 2 : -1]
                    if l.split()[1] == "9"
                ],
                int,
            )
        )
        - 1
    )
    center = np.zeros_like(x)
    if L == 25:
        center[:, 0] = np.sign(x[:, 0]) * 10
    a = np.array([A, 5, 5])
    q = np.abs(x - center)
    inner = ids[np.all(q[ids] < a + 0.001, axis=1)]
    outer = np.setdiff1d(ids, inner)
    y = x.copy()

    def scale(u, l, rad, new):
        return (
            np.minimum(u, l - rad) * (l - new) / (l - rad)
            + np.maximum(u - l + rad, 0) * new / rad
        )

    y[inner] = center[inner] + np.sign(x[inner] - center[inner]) * scale(
        q[inner], a, r, R
    )
    y[outer, 0] = scale(x[outer, 0] + L, 2 * L, c, C) - L
    y[outer, 2] = 10 - scale(10 - x[outer, 2], 20, c, C)
    # Shift interior midsides consistently with the corner displacements.
    delta = y - x
    for j, (i, k) in enumerate([(0, 1), (1, 2), (0, 2), (0, 3), (1, 3), (2, 3)]):
        y[t[:, 4 + j]] = x[t[:, 4 + j]] + (delta[t[:, i]] + delta[t[:, k]]) / 2
    y[ids] = x[ids] + delta[ids]
    start = lines.index("$Nodes") + 2
    for i, p in enumerate(y):
        lines[start + i] = str(i + 1) + " " + " ".join(map(str, p))
    target.write_text("\n".join(lines) + "\n")
    print(target, check(target)[2], np.linalg.norm(y - x, axis=1).max(), flush=True)


if __name__ == "__main__":
    match(Path(sys.argv[1]), sys.argv[2], Path(sys.argv[3]), Path(sys.argv[4]))
