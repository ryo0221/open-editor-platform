"""Discrete force-control limit, conditioned on mesh AND load-step checks."""

import json
import sys
from pathlib import Path
import numpy as np

from check_stability_series import assess
from bulk_report import bonded_interfaces


def verified_signs(report):
    # The onset must be the first loss on this sampled loading path.
    a, b = report["stabilityWindow"]["indices"]
    reactions = []
    for index, row in enumerate(report["history"]):
        if max(abs(row["balanceN"]), row["equilibriumResidualN"]) > 2e-6 * max(
            1, abs(row["reactionN"])
        ):
            raise ValueError("force balance")
        if row["residual"] > 1.0e-9:
            raise ValueError("damage stationarity")
        reactions.append(row["reactionN"])
        if not index:
            continue
        q = (row.get("trialWork") or {}).get("spectrum", {})
        if (
            not q.get("fixedGripPositive")
            or q.get("method") != "condensed grip"
            or not (0 <= q["kktResidual"] <= 1.0e-6)
            or q["criticalNodes"] <= 0
        ):
            return False
        if index <= a:
            if not (
                q["positiveCone"]
                and q["lowerNPerMm"] > 0
                and not q["negativeAdmissible"]
            ):
                return False
        elif not (
            q["negativeAdmissible"]
            and q["trialNPerMm"] < 0
            and abs(q["slopeN"]) <= 1.0e-5
            and not q["positiveCone"]
        ):
            return False
    return (
        int(np.argmax(reactions)) in (a, b)
        and np.all(np.diff(reactions[: a + 1]) > 0)
        and np.all(np.diff(reactions[b:]) < 0)
    )


def limit(first, second):
    if len(first) != len(second):
        raise ValueError("different mesh series")
    coarse, fine = map(assess, (first, second))
    loads = []
    steps = []
    for before, after in zip(first, second):
        if bonded_interfaces(before) != bonded_interfaces(after):
            raise ValueError("changed bonded interface")
        if "sweep" not in before or "sweep" not in after:
            raise ValueError("full sweep required")
        for key in (
            "points",
            "cells",
            "mesh",
            "mesher",
            "grips",
            "sources",
            "sweep",
            "size",
            "minSize",
        ):
            if before[key] != after[key]:
                raise ValueError("changed mesh or specimen")

        def config(r):
            return {k: v for k, v in r["settings"].items() if k != "path"}

        if config(before) != config(after):
            raise ValueError("changed settings")
        paths = [r["settings"]["path"] for r in (before, after)]
        if paths[0][-1] != paths[1][-1] or not all(v in paths[1] for v in paths[0]):
            raise ValueError("non-nested loading")
        intervals = [r["stabilityWindow"]["travelMm"] for r in (before, after)]
        (l, h), (a, b) = intervals
        if not (l <= a < b <= h and b - a <= 0.500001 * (h - l)):
            raise ValueError("expected at least one bisection at loss of stability")
        steps.append(abs(before["peakN"] / after["peakN"] - 1))
        loads.extend(after["stabilityWindow"]["reactionsN"])
    low, high = fine["envelopeMm"]
    relative_width = (high - low) / high
    spread = (max(loads) - min(loads)) / min(loads) if min(loads) > 0 else None
    signed = all(verified_signs(r) for r in first + second)
    ok = (
        signed
        and spread is not None
        and max(spread, max(steps), relative_width) <= 0.02
        and all(
            r["windowsOverlap"] and r["peakWithinTwoPercent"] for r in (coarse, fine)
        )
    )
    return dict(
        meshSeries=[coarse, fine],
        peakIncrementChanges=steps,
        allSampledSignsVerified=bool(signed),
        displacementSpread=relative_width,
        endpointLoadSpread=spread,
        accepted=bool(ok),
        numericalLimitN=second[-1]["peakN"] if ok else None,
        sampledLoadsN=[min(loads), max(loads)] if ok else None,
        travelMm=fine["sharedInteriorMm"] if ok else None,
        unstableFractureN=None,
        safety=None,
        scope="First sampled force-control instability, linear kinematics and irreversible bonded AT2 only. Sample spread is not a continuum bound or an experimental strength.",
    )


if __name__ == "__main__":
    args = sys.argv[1:]
    if len(args) < 6 or len(args) % 2:
        raise ValueError("coarse load series followed by fine load series")
    reports = [json.loads(Path(path).read_text()) for path in args]
    n = len(reports) // 2
    result = limit(reports[:n], reports[n:])
    print(json.dumps(result, indent=2, allow_nan=False))
    sys.exit(0 if result["accepted"] else 1)
