"""Check mesh sensitivity of sampled force-control curvature transitions."""

import json
import sys
from pathlib import Path
import numpy as np
from bulk_stability import onset_window
from bulk_report import bonded_interfaces, force_settings


def summarize(report):
    history = report["history"]
    path = np.array(report["settings"]["path"], float)
    travel = np.linalg.norm(path, axis=1)
    reactions = np.array([r["reactionN"] for r in history], float)
    if (
        len(history) != len(path)
        or path.shape != (len(history), 3)
        or not np.isfinite(path).all()
        or travel[0] != 0
        or not np.all(np.diff(travel) > 0)
        or not np.isfinite(reactions).all()
        or report["peakN"] != max(reactions)
        or not 0 < reactions.argmax() < len(reactions) - 1
        or reactions[-1] >= max(reactions)
    ):
        raise ValueError("incomplete force history")
    window = onset_window(travel, history)
    if not window or window != report["stabilityWindow"]:
        raise ValueError("unverified stability window")
    a, b = [history[i]["trialWork"]["spectrum"] for i in window["indices"]]
    if "sweep" in report:
        if report["sweep"]["kind"] != "prism" or report["sweep"]["multiplicity"] != 1:
            raise ValueError("expected full section")
        if not all(
            q.get("fixedGripPositive") and q.get("method") == "condensed grip"
            for q in (a, b)
        ):
            raise ValueError("uncertified fixed-grip Hessian")
        left, right = a["lowerNPerMm"], b["trialNPerMm"]
        if abs(b["slopeN"]) > 1.0e-5 or a["negativeAdmissible"] or b["positiveCone"]:
            raise ValueError("invalid tangent witness")
    else:
        left, right = a["coneLowerNmm"], b["trialNmm"]
    if not (
        left > 0
        and right < 0
        and np.isfinite([left, right]).all()
        and all(
            0 <= r["kktResidual"] <= 1e-6 and r["criticalNodes"] > 0 for r in (a, b)
        )
    ):
        raise ValueError("unresolved curvature or stationarity")
    return dict(
        size=report["size"],
        nodes=len(report["points"]),
        cells=len(report["cells"]),
        travelMm=window["travelMm"],
        peakN=report["peakN"],
        reactionsN=window["reactionsN"],
    )


def assess(reports):
    if len(reports) < 3:
        raise ValueError("three refinements required")

    def physical(report):
        cfg = force_settings(report)
        # The post-solve eigensystem window does not alter the prescribed
        # path, material, mesh or nonlinear solution tolerance.
        cfg.get("bulkPhase", {}).pop("spectrumRangeMm", None)
        return cfg

    if any(physical(r) != physical(reports[0]) for r in reports):
        raise ValueError("different model or load stations")
    if any(bonded_interfaces(r) != bonded_interfaces(reports[0]) for r in reports):
        raise ValueError("different bonded interfaces")
    for key in ("sources", "grips", "mesher"):
        if any(r[key] != reports[0][key] for r in reports):
            raise ValueError("different model or load stations")
    if len(set(r["mesh"] for r in reports)) != len(reports):
        raise ValueError("duplicate mesh")
    rows = [summarize(r) for r in reports]
    if "sweep" in reports[0]:
        for a, b in zip(reports, reports[1:]):
            x, y = [np.asarray(q["sweep"]["stationsMm"]) for q in (a, b)]
            if not (
                len(x) < len(y)
                and x[0] == y[0]
                and x[-1] == y[-1]
                and np.diff(x).max() > np.diff(y).max()
                and a["minSize"] > b["minSize"] > 0
                and len(a["sweep"]["sectionTriangles"])
                < len(b["sweep"]["sectionTriangles"])
            ):
                raise ValueError("expected independent axial and section refinement")
    for a, b in zip(rows, rows[1:]):
        if not (
            a["size"] > b["size"] > 0
            and a["nodes"] < b["nodes"]
            and a["cells"] < b["cells"]
        ):
            raise ValueError("mesh density did not increase")
    changes = [abs(a["peakN"] / b["peakN"] - 1) for a, b in zip(rows, rows[1:])]
    intervals = [r["travelMm"] for r in rows[-3:]]
    left = max(a for a, b in intervals)
    right = min(b for a, b in intervals)
    return dict(
        levels=rows,
        spectrumRanges=[
            r["settings"].get("bulkPhase", {}).get("spectrumRangeMm") for r in reports
        ],
        relativePeakChanges=changes,
        peakWithinTwoPercent=max(changes[-2:]) <= 0.02,
        # Two strict opposite signs cannot share a transition if only the endpoints touch.
        windowsOverlap=left < right,
        sharedInteriorMm=[left, right] if left < right else None,
        envelopeMm=[min(a for a, b in intervals), max(b for a, b in intervals)],
        unstableFractureN=None,
        safety=None,
        scope="sampled mesh sensitivity only; path stability between stations unproven",
    )


if __name__ == "__main__":
    print(
        json.dumps(
            assess([json.loads(Path(p).read_text()) for p in sys.argv[1:]]),
            allow_nan=False,
            indent=2,
        )
    )
