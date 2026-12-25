"""Prepare a STEP with solids and independent planar midsurfaces for solid analysis.
No inference of loads, bonds or materials. Identity is local to the exact source
bytes and OCCT traversal. All parts are exported in source world coordinates.
"""

import argparse, hashlib, json, math
from pathlib import Path
import cadquery as cq


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def prepare(source, out, thickness=None, offset=0, *, settings=None):
    model = cq.importers.importStep(str(source)).vals()
    root = cq.Compound.makeCompound(model)
    solids = root.Solids()
    volume_count = len(solids)
    faces = root.Faces()
    owned = {f for solid in solids for f in solid.Faces()}
    loose = [f for f in faces if f not in owned]
    if not 1 <= len(solids) + len(loose) <= 64:
        raise ValueError("expected 1..64 parts")
    if (
        len(owned) != sum(len(s.Faces()) for s in solids)
        or set(root.Edges()) != {e for face in faces for e in face.Edges()}
        or set(root.Vertices()) != {v for face in faces for v in face.Vertices()}
    ):
        raise ValueError("shared faces or loose geometry")
    if not loose and (offset or thickness is not None):
        raise ValueError("no midsurfaces")
    sha = digest(source)
    identifiers = [f"{sha}/{i}" for i in range(volume_count + len(loose))]
    if settings is not None:
        if (
            thickness is not None
            or offset
            or set(settings) != set(identifiers[volume_count:])
        ):
            raise ValueError("midsurface IDs must match the source STEP exactly")
    else:
        settings = {
            k: dict(thicknessMm=thickness, offsetMm=offset)
            for k in identifiers[volume_count:]
        }
    used = set()
    for face, key in zip(loose, identifiers[volume_count:], strict=True):
        params = settings[key]
        if (
            not isinstance(params, dict)
            or set(params) != {"thicknessMm", "offsetMm"}
            or not all(
                type(v) in (int, float) and math.isfinite(v) for v in params.values()
            )
            or params["thicknessMm"] <= 0
        ):
            raise ValueError("positive thickness and finite offset required")
        height, shift = params["thicknessMm"], params["offsetMm"]
        edges = set(face.Edges())
        if face.geomType() != "PLANE" or used & edges:
            raise ValueError("only independent planar midsurfaces are supported")
        used.update(edges)
        axis = face.normalAt()
        start = face.translate(axis.multiply(shift - height / 2))
        plate = cq.Solid.extrudeLinear(
            start.outerWire(), start.innerWires(), axis.multiply(height)
        )
        if not math.isclose(plate.Volume(), face.Area() * height, rel_tol=1e-7):
            raise ValueError("shell volume")
        for other in solids:
            common = other.intersect(plate)
            if any(s.Volume() > 0 for s in common.Solids()):
                raise ValueError("thickened plate overlaps another body")
        solids.append(plate)
    out.mkdir()
    parts = []
    for index, solid in enumerate(solids):
        if not solid.isValid() or solid.Volume() <= 0:
            raise ValueError("invalid part")
        path = out / f"body-{index}.step"
        solid.exportStep(str(path))
        saved = cq.importers.importStep(str(path)).val()
        if (
            not saved.isValid()
            or len(saved.Solids()) != 1
            or not math.isclose(saved.Volume(), solid.Volume(), rel_tol=1e-7)
            or (saved.Center() - solid.Center()).Length > 1e-6
        ):
            raise ValueError("round trip")
        parts.append(
            dict(
                id=identifiers[index],
                kind="solid" if index < volume_count else "planarMidsurface",
                thicknessMm=(
                    None
                    if index < volume_count
                    else settings[identifiers[index]]["thicknessMm"]
                ),
                offsetMm=(
                    None
                    if index < volume_count
                    else settings[identifiers[index]]["offsetMm"]
                ),
                file=path.name,
                sha256=digest(path),
                volumeMm3=saved.Volume(),
                centerMm=saved.Center().toTuple(),
            )
        )
    (out / "parts.json").write_text(
        json.dumps(
            dict(source=sha, thicknessMm=thickness, offsetMm=offset, parts=parts),
            indent=2,
        )
    )


def restore(source, out, manifest):
    """Regenerate the same mixed model only from its original STEP and part set."""
    import tempfile

    data = json.loads(manifest.read_text())
    if data["source"] != digest(source):
        raise ValueError("source STEP has changed")
    if out.exists() or out.is_symlink():
        raise FileExistsError(out)
    settings = {}
    parts = data["parts"]
    if not 1 <= len(parts) <= 64:
        raise ValueError("part count")
    for index, part in enumerate(parts):
        file = manifest.parent / f"body-{index}.step"
        if (
            part["file"] != file.name
            or file.is_symlink()
            or digest(file) != part["sha256"]
        ):
            raise ValueError("saved STEP has changed")
        if part["kind"] == "planarMidsurface":
            settings[part["id"]] = {k: part[k] for k in ("thicknessMm", "offsetMm")}
    with tempfile.TemporaryDirectory(dir=out.parent) as folder:
        stage = Path(folder) / "parts"
        prepare(source, stage, settings=settings)
        regenerated = json.loads((stage / "parts.json").read_text())["parts"]
        for before, after in zip(parts, regenerated, strict=True):
            if (
                any(
                    before[k] != after[k]
                    for k in ("id", "kind", "file", "thicknessMm", "offsetMm")
                )
                or not math.isclose(
                    before["volumeMm3"], after["volumeMm3"], rel_tol=1e-7
                )
                or not math.dist(before["centerMm"], after["centerMm"]) <= 1e-6
            ):
                raise ValueError("part identity, volume or placement changed")
        stage.rename(out)


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("source", type=Path)
    p.add_argument("out", type=Path)
    p.add_argument("--thickness", type=float)
    p.add_argument("--offset", type=float, default=0)
    p.add_argument(
        "--settings",
        type=lambda path: json.loads(Path(path).read_text()),
        help="JSON object keyed by midsurface ID with thicknessMm and offsetMm",
    )
    p.add_argument(
        "--restore", type=Path, help="reload parts.json and verify archived STEP files"
    )
    args = vars(p.parse_args())
    manifest = args.pop("restore")
    if manifest is None:
        prepare(**args)
    elif (
        args["settings"] is not None or args["offset"] or args["thickness"] is not None
    ):
        p.error("restore cannot override midsurface properties")
    else:
        restore(args["source"], args["out"], manifest)
