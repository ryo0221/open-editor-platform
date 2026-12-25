"""Replay each refinement from the source STEP pair. Never accept external force data."""

from copy import deepcopy
from math import isfinite
from assembly import require
from bulk_report import force_convergence
from check_grip_limit import limit


def schedule(request):
    cfg = request["assembly"]
    phase = cfg["bulkPhase"]
    spec = phase["sweepSeries"]
    kind = spec["kind"]
    require(
        "sweepMesh" not in phase and kind in ("sector", "prism"), "sweep series type"
    )
    path = cfg["path"]
    require(3 <= len(path) <= 80, "sweep load series")
    if kind == "prism":
        require(
            set(spec) == {"kind", "levels", "coarseIndices"}
            and phase.get("forceSpectrum") is True,
            "expected nested tangent histories",
        )
        indices = spec["coarseIndices"]
        require(
            isinstance(indices, list)
            and 3 <= len(indices) < len(path)
            and all(type(i) is int for i in indices)
            and indices == sorted(set(indices))
            and indices[0] == 0
            and indices[-1] == len(path) - 1,
            "coarse load stations",
        )
        paths = [[path[i] for i in indices], path]
    else:
        require(
            set(spec) == {"kind", "levels"} and not phase.get("forceSpectrum"),
            "sector series settings",
        )
        paths = [path]
    levels = spec["levels"]
    require(
        isinstance(levels, list) and len(levels) == 3, "three spatial meshes required"
    )
    previous = None
    plans = []
    for level in levels:
        cells = {"band"} if kind == "prism" else {"band", "core", "ligament", "angles"}
        require(
            set(level) == {"size", "minSize"} | cells
            and all(type(level[k]) is int and 2 <= level[k] <= 64 for k in cells)
            and all(
                type(level[k]) in (int, float) and isfinite(level[k])
                for k in ("size", "minSize")
            )
            and 0 < level["minSize"] <= level["size"],
            "invalid refinement",
        )
        if previous is not None:
            require(
                all(previous[k] > level[k] for k in ("size", "minSize"))
                and all(previous[k] < level[k] for k in cells),
                "non-refining sequence",
            )
        previous = level
        single = deepcopy(request)
        single.update(size=level["size"], minSize=level["minSize"])
        options = single["assembly"]["bulkPhase"]
        del options["sweepSeries"]
        options["sweepMesh"] = dict(kind=kind, **{k: level[k] for k in sorted(cells)})
        plans.append(single)
    return paths, plans


def run_series(request, root, run):
    paths, plans = schedule(request)
    reports = []
    for i, path in enumerate(paths):
        levels = []
        for j, plan in enumerate(plans):
            work = root / f"study-{i}-{j}"
            work.mkdir()
            single = deepcopy(plan)
            single["assembly"]["path"] = path
            levels.append(run(single, work))
        reports.append(levels)
    finest = reports[-1][-1]
    method = "grip" if len(paths) == 2 else "reaction"
    try:
        if method == "grip":
            result = limit(*reports)
        else:
            result = force_convergence(reports[0])
            result["accepted"] = result["lastTwoWithinTwoPercent"]
    except ValueError as e:
        result = dict(
            accepted=False, reason=str(e), safety=None, unstableFractureN=None
        )
    result.update(
        method=method,
        requested=request["assembly"]["bulkPhase"]["sweepSeries"],
        records=[
            [
                dict(
                    mesh=r["mesh"],
                    size=r["size"],
                    nodes=len(r["points"]),
                    elements=len(r["cells"]),
                    peakN=r["peakN"],
                    window=r["stabilityWindow"],
                    path=r["settings"]["path"],
                    history=[
                        {k: v for k, v in row.items() if k != "damage"}
                        for row in r["history"]
                    ],
                )
                for r in levels
            ]
            for levels in reports
        ],
    )
    return dict(finest, series=result)
