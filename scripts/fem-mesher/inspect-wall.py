"""Sample a STEP wall without prescribing load, support or boundary motion."""

import argparse
from importlib import import_module
import json
from pathlib import Path
import tempfile

import gmsh as g
import numpy as np
from shell_clearance import shell_gap
from wall_samples import wall_samples

study = import_module("study-step")


def inspect(path, h, required):
    study.require(0 < h < 1e6 and 0 < required < 1e6, "invalid mm")
    g.initialize()
    try:
        g.option.setNumber("General.Terminal", 0)
        g.option.setNumber("General.NumThreads", 1)
        m = g.model
        m.occ.importShapes(str(path))
        m.occ.synchronize()
        solids = m.getEntities(3)
        study.require(
            len(solids) == 1 and len(m.getEntities(2)) <= 8192, "one solid required"
        )
        with tempfile.TemporaryDirectory() as root:
            mesh = Path(root) / "volume.msh"
            study.mesh_volume(m, solids, h, 0.6 * h, mesh)
            _, _, quality = study.check(mesh)
            study.require(
                quality["bad"] == 0
                and quality["jac"] >= 0.1
                and quality["radius"] >= 0.05
                and quality["angle"] >= 2,
                "mesh quality",
            )
            ids, x, _ = m.mesh.getNodes()
            xyz = np.empty((int(max(ids)) + 1, 3))
            xyz[ids] = x.reshape(-1, 3)
            xyz[0] = xyz[ids[0]]
            tri = m.mesh.getElementsByType(9)[1].reshape(-1, 6).astype(int)
            tets = m.mesh.getElementsByType(11)[1].reshape(-1, 10)[:, :4].astype(int)
            faces = {
                tag: i
                for _, i in m.getEntities(2)
                for tag in m.mesh.getElementsByType(9, i)[0]
            }
            tags = np.array([faces[t] for t in m.mesh.getElementsByType(9)[0]])
            audit = {}
            try:
                shell_gap(xyz, tri, np.zeros_like(xyz), audit=audit)
            except ValueError as exc:
                if "triangles " not in str(exc):
                    raise
                a, b = map(int, str(exc).split("triangles ")[-1].split(","))
                return dict(
                    status="contact-or-unresolved",
                    patch=study.ContactError(
                        a, b, tags, tri, xyz, np.zeros_like(xyz)
                    ).patch,
                )
            wall = wall_samples(xyz, tri, tets, tags)
            status = "unresolved"
            if wall.get("sampleMm", np.inf) < required - 1e-9:
                status = "thin-sample"
            elif "sampleMm" in wall and not wall["unresolved"]:
                status = "sampled-only"
            return dict(
                status=status,
                requiredMm=required,
                sizeMm=h,
                wall=wall,
                separation=audit,
                quality=quality,
            )
    finally:
        g.finalize()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("step", type=Path)
    parser.add_argument("--size", type=float, required=True)
    parser.add_argument("--minimum", type=float, required=True)
    parser.add_argument(
        "--cad-python",
        type=Path,
        help="CadQuery Python for continuous opposing-surface bounds",
    )
    for key in ("conversion", "manufacturing", "numerical"):
        parser.add_argument(
            "--" + key,
            type=float,
            default=1e-9 if key == "numerical" else 0,
            help="per-face displacement bound in mm, fixed opposing pairs",
        )
    parser.add_argument(
        "--oblique",
        action="store_true",
        help="include normal cosine <= -0.25 in continuous certificate",
    )
    parser.add_argument(
        "--inward",
        action="store_true",
        help="limit the proof to chords entering both selected inward halfspaces",
    )
    parser.add_argument(
        "--material",
        action="store_true",
        help="exclude chords inside a certified convex cavity",
    )
    args = parser.parse_args()
    from fractions import Fraction
    import math

    budget = dict(
        conversion=args.conversion,
        manufacturing=args.manufacturing,
        numerical=args.numerical,
    )
    if (
        not all(math.isfinite(x) and x >= 0 for x in budget.values())
        or not math.isfinite(args.minimum)
        or args.minimum <= 0
    ):
        parser.error("invalid bounds")
    target = Fraction(args.minimum) + 2 * sum(map(Fraction, budget.values()))
    threshold = float(target)
    if threshold < target:
        threshold = math.nextafter(threshold, math.inf)
    try:
        result = inspect(args.step, args.size, args.minimum)
    except (ValueError, RuntimeError, ArithmeticError) as exc:
        result = dict(status="unresolved", reason=str(exc))
    if args.cad_python and result["status"] in ("sampled-only", "thin-sample"):
        import subprocess

        try:
            proc = subprocess.run(
                [
                    str(args.cad_python.absolute()),
                    str(Path(__file__).with_name("wall_certificate.py")),
                    str(args.step),
                    str(threshold),
                    *(["--material"] if args.material else []),
                    *(["--inward"] if args.inward else []),
                    *(["--oblique"] if args.oblique else []),
                ],
                text=True,
                capture_output=True,
                timeout=180,
            )
            proof = json.loads(proc.stdout)
            result["certificate"] = proof
            if result["status"] == "sampled-only":
                result["status"] = (
                    "certified"
                    if proc.returncode == 0
                    and proof.get("status") == "certified"
                    and proof.get("lowerMm") == threshold
                    else "unresolved"
                )
        except (ValueError, OSError, subprocess.TimeoutExpired):
            result.update(status="unresolved", reason="CAD certificate unavailable")
    import hashlib

    result.update(
        stepHash=hashlib.sha256(args.step.read_bytes()).hexdigest(),
        perFaceMm=budget,
        requiredStepMm=threshold,
        conditionalLowerMm=args.minimum if result["status"] == "certified" else None,
        scope="tracked STEP opposing pairs only, no change in topology or opposing set"
        + (", material interior chords" if args.material else "")
        + (", inward chords only" if args.inward else ""),
    )
    print(json.dumps(result, allow_nan=False))
    if result["status"] not in ("sampled-only", "certified"):
        raise SystemExit(1)
