"""Projected pressure field sensitivity for coaxial coated spheres only."""

from contextlib import redirect_stdout
import io
import json
import numpy as np
import gmsh
from scipy.interpolate import LinearNDInterpolator
from test_elastic_layer import run


def fields(size):
    with redirect_stdout(io.StringIO()):
        rows = run(0.5, fit=True, finite=True, layer=size, angle=10)
    return projected(rows)


def projected(rows):
    # Infer the contact front from deformed gaps on both sides.
    grid = np.linspace(-1, 1, 201)
    y, z = np.meshgrid(grid, grid)
    result = []
    for row in rows:
        if not row.get("gapSamples"):
            result.append(np.zeros_like(y))
            continue
        samples = np.array(row["gapSamples"])
        if not np.isfinite(samples).all():
            raise ValueError("non-finite gap samples")
        interp = LinearNDInterpolator(samples[:, 1:3], samples[:, 3])
        gap = interp(y, z)
        # The projected candidate hull must surround the positive pressure set.
        from scipy.spatial import ConvexHull

        hull = ConvexHull(samples[:, 1:3])
        if not np.all(samples[hull.vertices, 3] > 0):
            raise ValueError("open pressure contour")
        result.append(np.maximum(0, -100 * np.nan_to_num(gap)))
    return np.array(result)


if __name__ == "__main__":
    gmsh.initialize()
    try:
        gmsh.option.setNumber("General.Terminal", 0)
        prev = None
        for size in (0.2, 0.16, 0.12):
            data = fields(size)
            if prev is not None:
                err = np.linalg.norm(data - prev, axis=(1, 2))
                norm = np.linalg.norm(data, axis=(1, 2))
                assert np.all(err[norm == 0] == 0)
                assert np.max(err[norm > 0] / norm[norm > 0]) < 0.02
                xor = np.sum((data > 0) ^ (prev > 0), axis=(1, 2))[norm > 0]
                mismatch = xor / np.sum(data > 0, axis=(1, 2))[norm > 0]
                assert np.max(mismatch) < 0.02
                print(
                    json.dumps(
                        dict(
                            size=size,
                            areaXor=mismatch.tolist(),
                            relativeL2=(err[norm > 0] / norm[norm > 0]).tolist(),
                        )
                    ),
                    flush=True,
                )
            prev = data
    finally:
        gmsh.finalize()


def coupled_series(reports):
    """Coaxial YZ benchmark only. Check two successive full-history comparisons."""
    from contact_convergence import study_pair

    if len(reports) < 3:
        raise ValueError("three levels required")
    comparisons = []
    previous = None
    for i, r in enumerate(reports):
        layer = r["settings"]["surfaceLayer"]
        rows = [s["pairs"][0]["surfaceLayer"] for s in r["history"]]
        if layer["kn"] != 100 or not layer["elasticCores"].get("reportGap"):
            raise ValueError("expected benchmark pressure law and gap recording")
        if any(p["sites"] and not p.get("gapSamples") for p in rows):
            raise ValueError("missing active pressure field")
        current = projected(rows)
        if (
            not np.isfinite(current).all()
            or not current.any()
            or any(
                np.any(edge)
                for edge in (current[:, [0, -1], :], current[:, :, [0, -1]])
            )
        ):
            raise ValueError("empty or clipped benchmark field")
        if previous is not None:
            item = study_pair(reports[i - 1], r)
            norm = np.linalg.norm(current, axis=(1, 2))
            active = norm > 0
            if np.any((np.linalg.norm(previous, axis=(1, 2)) > 0) != active):
                raise ValueError("different active poses")
            metrics = item["maxRelative"]
            delta = current - previous
            rel = np.linalg.norm(delta, axis=(1, 2))[active] / norm[active]
            area = (
                np.sum((current > 0) ^ (previous > 0), axis=(1, 2))[active]
                / np.sum(current > 0, axis=(1, 2))[active]
            )
            metrics["projectedPressureL2"] = float(max(rel))
            metrics["projectedAreaXor"] = float(max(area))
            item["activePoses"] = []
            for index, error, xor in zip(
                np.flatnonzero(active), rel, area, strict=True
            ):
                field = delta[index]
                z, y = np.unravel_index(np.abs(field).argmax(), field.shape)
                item["activePoses"].append(
                    dict(
                        pose=r["history"][index]["pose"],
                        pressureL2=float(error),
                        areaXor=float(xor),
                        peakDifferenceMPa=float(field[z, y]),
                        peakYZmm=[float(y / 100 - 1), float(z / 100 - 1)],
                    )
                )
            comparisons.append(item)
        previous = current
    return dict(
        comparisons=comparisons,
        lastTwoWithinTwoPercent=all(
            x["materialRecorded"] and max(x["maxRelative"].values()) <= 0.02
            for x in comparisons[-2:]
        ),
        safety=None,
    )
