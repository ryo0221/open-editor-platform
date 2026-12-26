"""Versions of the packages a STEP study depends on, without loading a solver (#385)."""

import json
from importlib.metadata import PackageNotFoundError, version

NAMES = ("cadquery", "cadquery-ocp", "ngsolve", "netgen-mesher", "gmsh", "numpy", "scipy")


def versions(names=NAMES):
    found = {}
    for name in names:
        try:
            found[name] = version(name)
        except PackageNotFoundError:
            pass
    return found


if __name__ == "__main__":
    print(json.dumps(versions()))
