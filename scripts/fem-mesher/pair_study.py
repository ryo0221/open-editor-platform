"""Intake only. A valid STEP pair is not permission to transfer actions or solve."""

import contextlib
import json
import sys

from step_inputs import step_files, number, elastic_constants
from step_deviation import check_weights
from step_placement import placement
from wall_transfer import traced_step


def vector(row, size):
    return isinstance(row, list) and len(row) == size and all(map(number, row))


def conditions(editor):
    pose = editor["placement"]
    if not vector(pose["translation"], 3) or not vector(pose["rotation"], 4):
        raise ValueError("invalid placement")
    placement(editor)
    m = editor["material"]
    if m["model"] != "linear-elastic-isotropic":
        raise ValueError("invalid material")
    elastic_constants(m)
    strength = editor["strength"]
    if (
        not all(
            number(strength[k]) and strength[k] > 0
            for k in ("yieldMPa", "tensileMPa", "required")
        )
        or type(strength["applicable"]) is not bool
        or not all(
            isinstance(strength[k], str) and strength[k].strip()
            for k in ("source", "conditions")
        )
        or strength.get("others")
        or type(strength.get("cracked", False)) is not bool
    ):
        raise ValueError("invalid strength")
    kinds = set()
    seen = set()
    for action in editor["actions"]:
        kind = action["kind"]
        faces = action["faces"]
        key = action["id"]
        if not isinstance(key, str) or not key or key in seen:
            raise ValueError("invalid action ID")
        seen.add(key)
        if not faces or not all(vector(row, 4) and row[3] > 0 for row in faces):
            raise ValueError("invalid face signature")
        value = action.get("value")
        if not (
            (kind == "fixed" and value is None)
            or (kind == "force" and vector(value, 3))
            or (kind == "pressure" and number(value))
        ):
            raise ValueError("unsupported action")
        kinds.add(kind)
    if "fixed" not in kinds or not kinds.intersection(("force", "pressure")):
        raise ValueError("fixed and loaded faces required")


def study(data):
    try:
        if set(data) != {"before", "after", "inputs", "editor"} or set(
            data["inputs"]
        ) != {"before", "after"}:
            raise ValueError("invalid pair fields")
        conditions(data["editor"])
        solids = {}
        with step_files(data) as paths:
            for path in paths:
                try:
                    solid, _ = traced_step(path, audit=check_weights, strict=True)
                except ValueError as error:
                    return dict(status="held", side=path.stem, reason=str(error))
                solids[path.stem] = dict(
                    volumeMm3=solid.Volume(), faceCount=len(solid.Faces())
                )
        return dict(status="loaded", unit="mm", inputs=data["inputs"], solids=solids)
    except KeyError as error:
        return dict(status="held", reason=f"missing {error.args[0]}")
    except ValueError as error:
        return dict(status="held", reason=str(error))
    except (RuntimeError, TypeError, ArithmeticError, IndexError, AttributeError):
        return dict(status="held", reason="invalid STEP pair or conditions")


if __name__ == "__main__":
    with contextlib.redirect_stdout(sys.stderr):
        result = study(json.load(sys.stdin))
    print(json.dumps(result, allow_nan=False))
