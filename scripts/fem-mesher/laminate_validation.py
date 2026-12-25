"""Leave out one measured mixed-mode toughness at a time, NASA/TM-2002-211737 App. D."""

import json
from pathlib import Path
import sys
import math
from scipy.optimize import minimize_scalar
from laminate_control import CASES


def fit(excluded=None):
    training = [(x, g) for x, _, g, _, _ in CASES if x != excluded and 0 < x < 1]
    opening, shear = CASES[0][2], CASES[-1][2]

    def loss(exponent):
        return sum(
            (measured - opening - (shear - opening) * x**exponent) ** 2
            for x, measured in training
        )

    result = minimize_scalar(loss, bounds=(0.01, 30), method="bounded")
    if not result.success or not 0.011 < result.x < 29.999:
        raise ValueError("undetermined BK exponent")
    return float(result.x)


def compare(report):
    if report.get("material") != "AS4/PEEK" or report.get("eta") != 2.284:
        raise ValueError("expected the published AS4/PEEK series")
    records = []
    for case, (mode, length, measured, peak, lever) in zip(
        report["cases"], CASES, strict=True
    ):
        if (mode, length, measured, peak, lever) != tuple(
            case[k]
            for k in (
                "modeII",
                "initialMm",
                "measuredGc",
                "experimentalPeakN",
                "leverMm",
            )
        ):
            raise ValueError("mismatched specimen")
        if lever is None:
            continue
        if not case["converged"] or len(case["levels"]) < 3:
            raise ValueError("unverified beam refinement")
        eta = fit(mode)

        def estimate(frac):
            return CASES[0][2] + (CASES[-1][2] - CASES[0][2]) * frac**eta

        loads = []
        for level in case["levels"]:
            state = level["path"][0]
            gi, gii, p = state["GI"], state["GII"], state["loadN"]
            if state["extensionMm"] != 0 or not min(gi, gii, p) > 0:
                raise ValueError("missing release rates")
            actual = gii / (gi + gii)
            # GI+GII scales quadratically with applied load. The unit
            # compliance derivative contains no measured toughness.
            loads.append(math.sqrt(estimate(actual) / ((gi + gii) / p**2)))
        records.append(
            dict(
                heldOutModeII=mode,
                trainingModeII=[x[0] for x in CASES if x[0] != mode],
                exponent=eta,
                measuredGc=measured,
                predictedGc=estimate(mode),
                toughnessDifference=estimate(mode) / measured - 1,
                beamModeII=actual,
                loadsN=loads,
                maximumN=peak,
                relativeToPeak=loads[-1] / peak - 1,
            )
        )
    return dict(
        source=report["source"],
        scope="Leave-one-mode-out within one experimental series. Compare initiation to measured peak. No external validation.",
        allModesFit=fit(),
        heldOut=records,
        safety=None,
    )


if __name__ == "__main__":
    data = json.loads(Path(sys.argv[1]).read_text())
    print(json.dumps(compare(data.get("laminate", data)), allow_nan=False))
