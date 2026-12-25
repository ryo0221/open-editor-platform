"""Identify all equally near trimmed STEP face pairs in original body coordinates."""

import numpy as np


def track(m, solids, moving, pivot, axis, angle, shift, pairs, budget):
    from contact_search import closest, surfaces

    # A copied solid may have re-numbered, indistinguishable faces.
    # Move individual copies to preserve provenance even for repeated geometry.
    copies = []
    faces = []
    try:
        for i, solid in enumerate(solids):
            group = []
            for tag in surfaces(m, solid):
                source = (2, tag)
                entity = source
                if i == moving:
                    (entity,) = m.occ.copy([source])
                    copies.append(entity)
                group.append((tag, entity))
            faces.append(group)
        m.occ.rotate(copies, *pivot, *axis, np.deg2rad(angle))
        m.occ.translate(copies, *shift)
        boxes = {
            e: np.asarray(m.occ.getBoundingBox(*e)) for group in faces for _, e in group
        }
        for row in pairs:
            i, j = row["bodies"]
            distance = row["distanceMm"]
            found = []
            for left, a in faces[i]:
                for right, b in faces[j]:
                    budget[0] -= 1
                    if budget[0] < 0:
                        raise ValueError("face pair tracking budget")
                    x, y = boxes[a], boxes[b]
                    if np.any(
                        np.maximum(x[:3] - y[3:], y[:3] - x[3:]) > distance + 1e-6
                    ):
                        continue
                    d, _, _ = closest(m, a, b)
                    if d <= distance + 1e-6:
                        found.append([left, right])
            if not found and not row["intersectionMm3"]:
                raise ValueError("nearest trimmed faces unresolved")
            row["nearestSourcePairs"] = sorted(found)
            row["containedOrUnresolved"] = not found
    finally:
        if copies:
            m.occ.remove(copies, recursive=True)
            m.occ.synchronize()
