"""Check refinement of a fixed physical evaluation point, not the corner peak."""

import json, sys
import numpy as np


def assess(rows):
    if len(rows) < 3:
        raise ValueError("three refinements required")
    a = rows[0]
    first = a["gauge"]
    changes = []
    for i, r in enumerate(rows):
        g = r["gauge"]
        x = np.asarray(g["point"])
        if not (
            first["source"].strip()
            and first["source"] == g["source"]
            and first["distance"] == g["distance"] > 0
            and g["point"] == first["point"]
            and r["anchor"] == a["anchor"]
            and abs(np.linalg.norm(x - r["anchor"]) - g["distance"]) < 1e-9
            and 0 <= r["residual"] < 1e-8
            and abs(r["reaction"] + 500) < 1e-4
            and r["minAngle"] >= 2
            and r["minRadius"] >= 0.05
            and np.isfinite([g["elementDiameterMm"], g["vm"], g["principal"]]).all()
            and min(g["elementDiameterMm"], g["vm"], g["principal"]) > 0
        ):
            raise ValueError("inconsistent gauge, quality or equilibrium")
        if i:
            prior = rows[i - 1]
            if (
                prior["elements"] >= r["elements"]
                or prior["gauge"]["elementDiameterMm"] <= g["elementDiameterMm"]
            ):
                raise ValueError("evaluation element not refined")
            changes.append(
                [abs(prior["gauge"][k] / g[k] - 1) for k in ("vm", "principal")]
            )
    return dict(
        point=first["point"],
        source=first["source"],
        distanceMm=first["distance"],
        relativeChanges=changes,
        withinTwoPercent=max(map(max, changes[-2:])) <= 0.02,
        peakSafety=None,
    )


if __name__ == "__main__":
    print(json.dumps(assess([json.loads(l) for l in sys.stdin])))
