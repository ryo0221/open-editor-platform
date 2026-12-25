"""Three connected seed disks. A prescribed fork tests its evolution, not spontaneous branching."""

import json
from pathlib import Path
from functools import lru_cache
from unittest.mock import patch
import test_assembly
from branch_sections import history


def series(folder, local=False, *, quadrature=4, levels=None):
    folder.mkdir(exist_ok=True)
    seeds = [dict(centerMm=[5, 1, 2], normal=[1, 0, 0], radiusMm=1.5, halfWidthMm=0.39)]
    for s in (-1, 1):
        seeds.append(
            dict(
                centerMm=[5 + s * 0.7, 2.85, 2],
                normal=[1, -s * 0.75, 0],
                radiusMm=1.6,
                halfWidthMm=0.39,
            )
        )
    cfg = dict(
        bonded=True,
        source="synthetic fork study",
        seedQuadrature=quadrature,
        alignedBoxes=not local,
        refineSeed=local,
        GcNPerMm=[0.02, 0.03],
        lengthMm=1.25,
        seeds=seeds,
    )
    path = [
        [x, 0, 0]
        for x in [
            0,
            0.0005,
            0.001,
            0.0015,
            0.002,
            0.0025,
            0.003,
            0.004,
            0.006,
            0.009,
            0.012,
        ]
    ]
    with patch.object(test_assembly, "block", lru_cache(None)(test_assembly.block)):
        for h in levels or (
            [1.0, 0.9, 0.8, 0.7, 0.6, 0.55] if local else [0.66, 0.56, 0.49, 0.4]
        ):
            row = test_assembly.run(
                h,
                {},
                path,
                minimum_ratio=0.4 if local else 0.6,
                bulkPhase=cfg,
                interfaces=[],
            )
            (folder / f"fork-{h}.json").write_text(json.dumps(row, allow_nan=False))
            slices = history(row, [0, 1, 0], [0.25, 1, 1.5, 2, 2.5, 3, 3.5, 3.75])
            print(
                json.dumps(
                    dict(
                        h=h,
                        peakN=row["peakN"],
                        history=slices,
                        reactions=[p["reactionN"] for p in row["history"]],
                    ),
                    allow_nan=False,
                ),
                flush=True,
            )
            assert row["safety"] is None


if __name__ == "__main__":
    import argparse

    parser = argparse.ArgumentParser()
    parser.add_argument("folder", type=Path)
    parser.add_argument("--local", action="store_true")
    parser.add_argument("--quadrature", type=int, choices=range(3, 7), default=4)
    parser.add_argument("--levels", type=float, nargs="+")
    args = parser.parse_args()
    series(args.folder, args.local, quadrature=args.quadrature, levels=args.levels)
