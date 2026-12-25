"""Compare finite-strain torsion fields on independently meshed ellipsoids."""

import io
import json
from contextlib import redirect_stdout
import gmsh
import numpy as np
from test_elastic_layer import run
from test_contact_field import projected


def compare(rows):
    prev = None
    for h, states in rows:
        loaded = [s for s in states if s.get("gapSamples")]
        assert len(loaded) == 15
        assert all(
            s["minimumJacobian"] > 0 and s["forceResidual"] < 1e-7 for s in loaded
        )
        data = projected(states)
        assert not np.any(data[:, [0, -1], :]) and not np.any(data[:, :, [0, -1]])
        report = dict(
            sizeMm=h,
            maxGreenNorm=max(s["peakGreenStrainNorm"] for s in loaded),
            minJacobian=min(s["minimumJacobian"] for s in loaded),
            maxDisplacementMm=max(s["maxElasticMm"] for s in loaded),
        )
        if prev is not None:
            norm = np.linalg.norm(data, axis=(1, 2))
            err = np.linalg.norm(data - prev, axis=(1, 2))
            assert np.all(err[norm == 0] == 0)
            xor = np.sum((data > 0) ^ (prev > 0), axis=(1, 2))
            report.update(
                maxAreaXor=float(
                    max(xor[norm > 0] / np.sum(data > 0, axis=(1, 2))[norm > 0])
                ),
                maxPressureL2=float(max(err[norm > 0] / norm[norm > 0])),
            )
            if h <= 0.12:
                assert report["maxAreaXor"] < 0.02
                assert report["maxPressureL2"] < 0.02
        print(json.dumps(report), flush=True)
        prev = data


def series():
    for h in (0.2, 0.16, 0.12, 0.114):
        with redirect_stdout(io.StringIO()):
            rows = run(
                0.5,
                E=180,
                fit=True,
                finite=True,
                angle=15,
                ellipsoids=True,
                adaptive=True,
                band=0.002,
                layer=h,
            )
        yield h, rows


if __name__ == "__main__":
    gmsh.initialize()
    try:
        gmsh.option.setNumber("General.Terminal", 0)
        compare(series())
    finally:
        gmsh.finalize()
