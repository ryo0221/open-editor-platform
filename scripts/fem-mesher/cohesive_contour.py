"""Boundary of the union of the P1 initial flaw and irreversible failure sets."""

import numpy as np


def contour(faces, points, seed, failure):
    # Interpolating the nodal maximum can connect two disjoint regions.
    # Interpolate each field separately and clip one contour by the other.
    fields = (seed, failure)
    cuts = np.zeros(len(faces), bool)
    for f in fields:
        sign = f[faces] >= 0
        cuts |= sign.any(axis=1) & ~sign.all(axis=1)
    segments = []
    for face in faces[cuts]:
        cross = None
        for primary, other in (fields, fields[::-1]):
            ends = []
            for i, j in map(sorted, zip(face, np.roll(face, 1))):
                u, v = primary[i], primary[j]
                if (u >= 0) == (v >= 0):
                    continue
                if u == 0 or v == 0:
                    k = i if u == 0 else j
                    ends.append((points[k], other[k]))
                else:
                    t = u / (u - v)
                    ends.append(
                        (
                            points[i] + t * (points[j] - points[i]),
                            other[i] + t * (other[j] - other[i]),
                        )
                    )
            if not ends:
                continue
            (a, x), (b, y) = ends
            if x >= 0 and y >= 0:
                # Coincident cuts with matching sides contribute only once.
                if (
                    x != 0
                    or y != 0
                    or primary is not seed
                    or not np.array_equal(primary[face] >= 0, other[face] >= 0)
                ):
                    continue
            elif max(x, y) >= 0:
                if cross is None:
                    cross = (
                        a if x == 0 else b if y == 0 else a + (b - a) * (x / (x - y))
                    )
                if x >= 0:
                    a = cross
                else:
                    b = cross
            if not np.array_equal(a, b):
                segments.append([a.tolist(), b.tolist()])
    return segments
