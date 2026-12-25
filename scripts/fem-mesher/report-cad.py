"""Summarize independently meshed trials alongside the paired editor sensitivity study."""

import hashlib
import json
from pathlib import Path
import sys
import numpy as np
from control_inputs import case_key


def values(level):
    return np.array([level["vm"], level["trace"][4], level["disp"]])


def stage_comparison(row, level):
    audit = level["boundaryAudit"]
    other = np.array(
        [
            level["metrics"]["max-von-mises"],
            level["trace"][4],
            level["metrics"]["max-displacement"],
        ]
    )
    if np.any(other <= 0) or not np.isfinite(other).all():
        raise ValueError("invalid editor stage")
    return dict(
        editorSettings=level["settings"],
        editorVolume=audit["volume"],
        editorStiffnessNPerMm=620 / other[2],
        editorValues=other.tolist(),
        editorPeakPoints=[
            level["trace"][:3],
            audit["principalPoint"],
            audit["displacementPoint"],
        ],
        relativeToEditor=(values(row) / other - 1).tolist(),
    )


def report(root, editor):
    if case_key(editor) != (root / "case.sha256").read_text():
        raise ValueError("editor and CAD control inputs differ")
    references = []
    results = []
    cases = [
        ("0-shrink", 0, False),
        ("0.1-shrink", 0.1, False),
        ("0.3-shrink", 0.3, False),
        ("0.3-shear", 0.3, True),
    ]
    if (root / "0.05-shrink.json").exists():
        cases.insert(1, ("0.05-shrink", 0.05, False))
    if (root / "0.3-balanced.json").exists():
        cases.append(("0.3-balanced", 0.3, False))
    for stem, limit, shear in cases:
        rows = json.loads((root / (stem + ".json")).read_text())
        digest = (
            "sha256:"
            + hashlib.sha256((root / (stem + ".step")).read_bytes()).hexdigest()
        )
        if len(rows) < 4 or len(set(r["mesh"] for r in rows)) != len(rows):
            raise ValueError("incomplete mesh sequence")
        for i, row in enumerate(rows):
            if (
                not np.isfinite(
                    [*values(row), row["reaction"][0], row["residual"]]
                ).all()
                or np.any(values(row) <= 0)
                or row["residual"] < 0
                or row["hash"] != digest
                or row["quality"]["bad"]
                or abs(row["reaction"][0] + 620) > 1e-4
                or row["residual"] > 1e-8
                or (
                    i
                    and row["quality"]["elements"] <= rows[i - 1]["quality"]["elements"]
                )
            ):
                raise ValueError("failed control")
        last = rows[-1]
        samples = last["cadSamples"]
        if len(samples) != 6:
            raise ValueError("missing face audit")
        current = values(last)
        previous = values(rows[-2])
        change = abs(current - previous) / np.maximum(abs(current), abs(previous))
        converged = bool(np.all(change <= 0.02))
        if limit == 0:
            references = rows
            paired = editor
        else:
            paired = next(
                x["assessment"]
                for x in editor["comparisons"]
                if x["limit"] == limit and x["shear"] == shear
            )
        final = paired["levels"][-1]
        other = np.array(
            [
                final["metrics"]["max-von-mises"],
                final["trace"][4],
                final["metrics"]["max-displacement"],
            ]
        )
        baseline = references[len(rows) - 1]
        base = values(baseline)
        previous_base = values(references[len(rows) - 2])
        ready = bool(
            np.all(
                abs(base - previous_base)
                <= 0.02 * np.maximum(abs(base), abs(previous_base))
            )
        )
        diff = abs(current / base - 1)
        history = [
            abs(values(a) / values(b) - 1) for a, b in zip(rows[-3:-1], rows[-2:])
        ]
        base_history = [
            abs(values(a) / values(b) - 1)
            for a, b in zip(
                references[len(rows) - 3 : len(rows) - 1],
                references[len(rows) - 2 : len(rows)],
            )
        ]
        stable = bool(np.max(history + base_history) <= 0.02)
        # The control material is synthetic. Never propagate these ratios
        # to a production assessment or to a different boundary law.
        factors = None
        if stable and ready and converged and np.all(diff <= 0.02):
            factors = dict(
                yieldRatio=float(275 / current[0]),
                brittleRatio=float(340 / current[1]),
                source="synthetic 275/340 MPa, independent STEP only",
            )
        results.append(
            dict(
                trial=stem,
                lastTwoRelative=np.asarray(history).tolist(),
                baselineLastTwoRelative=np.asarray(base_history).tolist(),
                lastTwoStable=stable,
                syntheticControl=factors,
                sameBoundaryLaw=stem != "0.3-balanced",
                editorComparison="shear" if shear else "shrink",
                stages=[
                    dict(
                        pairedStage=(
                            stage_comparison(r, paired["levels"][i])
                            if i < len(paired["levels"])
                            else None
                        ),
                        mesh=r["mesh"],
                        volume=r["volume"],
                        cadVolume=r["cadVolume"],
                        stiffnessNPerMm=abs(r["reaction"][0]) / r["disp"],
                        values=values(r).tolist(),
                        peakPoints=[
                            r["trace"][:3],
                            r["principalPoint"],
                            r.get("displacementPoint"),
                        ],
                        faceSamples=r.get("cadSamples"),
                    )
                    for i, r in enumerate(rows)
                ],
                hash=digest,
                mesh=last["mesh"],
                elements=last["quality"]["elements"],
                volume=last["volume"],
                values=current.tolist(),
                change=change.tolist(),
                relative=diff.tolist() if ready and converged else None,
                baselineMesh=baseline["mesh"],
                peakLocations=dict(
                    vm=[last["trace"][:3], final["trace"][:3]],
                    principal=[
                        last["principalPoint"],
                        final["boundaryAudit"]["principalPoint"],
                    ],
                    displacement=[
                        last["displacementPoint"],
                        final["boundaryAudit"]["displacementPoint"],
                    ],
                ),
                pairedDifference=(current - other).tolist(),
                meshToSurface=max(x["meshToSurface"] for x in samples),
                surfaceToMeshUpper=max(x["surfaceToMeshUpper"] for x in samples),
                responseWithinTolerance=bool(
                    ready and converged and np.all(diff <= 0.02)
                ),
            )
        )
    return results


if __name__ == "__main__":
    print(
        json.dumps(
            report(Path(sys.argv[1]), json.loads(Path(sys.argv[2]).read_text())),
            allow_nan=False,
            indent=2,
        )
    )
