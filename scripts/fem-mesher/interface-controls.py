"""Reduced reference problems, mm N MPa. No arbitrary assembly or lifetime claim."""

import json, math
import ngsolve as ng
from ngsolve.meshes import Make1DMesh


def flexibility(n, length, rigidity, bending):
    # Unit tip force. Solve for rotation (bending) or axial displacement.
    mesh = Make1DMesh(n)
    V = ng.H1(mesh, order=2, dirichlet="left")
    u, v = V.TnT()
    K = ng.BilinearForm(rigidity / length * ng.grad(u) * ng.grad(v) * ng.dx)
    f = ng.LinearForm(V)
    if bending:
        f += length * v * ng.dx
    else:
        f += v * ng.ds("right")
    K.Assemble()
    f.Assemble()
    w = ng.GridFunction(V)
    w.vec.data = K.mat.Inverse(V.FreeDofs(), inverse="sparsecholesky") * f.vec
    return ng.InnerProduct(w.vec, f.vec)


def crack(d, n, da):
    E, b, h, a = d["E"], d["width"], d["arm"], d["crack"]
    I = b * h**3 / 12

    # Two identical cantilevers with opposing transverse and axial end loads.
    def C(x):
        return [
            2 * flexibility(n, x, E * I, True),
            2 * flexibility(n, x, E * b * h, False),
        ]

    c = C(a)
    G = [
        p * p * (r - l) / (4 * da * b)
        for p, l, r in zip(d["loads"], C(a - da), C(a + da))
    ]
    P, Q = d["loads"]
    ref = [P**2 * a * a / (b * E * I), Q**2 / (b * b * E * h)]
    if any(abs(x - y) > 1e-3 * max(1e-12, y) for x, y in zip(G, ref)):
        raise ArithmeticError("compliance sensitivity")
    mode = G[1] / sum(G)
    gc = d["GIc"] + (d["GIIc"] - d["GIc"]) * mode ** d["eta"]
    onset = math.sqrt(gc / sum(G))
    # At fixed dead loads, check the available energy over the next
    # virtual extension. For the opening component, G increases with a.
    extended = C(a + da)
    release = sum((y - x) * p * p / 2 for x, y, p in zip(c, extended, d["loads"]))
    exact = P**2 * ((a + da) ** 3 - a**3) / (3 * E * I) + Q**2 * da / (E * b * h)
    if not math.isclose(release, exact, rel_tol=1e-6):
        raise ArithmeticError("energy")

    return dict(
        cells=n,
        incrementMm=da,
        G=G,
        energyReleasedNmm=release,
        energyError=abs(release / exact - 1),
        criticalLoadsN=[v * onset for v in d["loads"]],
        reference=ref,
        Gc=gc,
        displacement=[x * y for x, y in zip(c, d["loads"])],
        onsetMultiplier=onset,
        unstableMultiplier=onset if P and d["GIc"] <= d["GIIc"] else None,
        control="dead load, constant toughness at fixed mix",
        fatigue=None,
    )


def contact(d, n):
    # Independent axial strips, rigid indenter. Exact tangential return map
    # for piecewise constant normal force during each slide.
    k = 1 / flexibility(n, d["length"], d["E"], False)
    if not math.isclose(k, d["E"] / d["length"], rel_tol=1e-8):
        raise ArithmeticError("axial stiffness")
    out = []
    for gap in d["gaps"]:
        slip = x = t = p = closure = 0.0
        history = []
        for y, z in d["path"]:
            depth = max(0, y - gap)
            normal = k * depth
            if normal != p and z != x:
                raise ValueError("split normal and sliding steps")
            limit = d["mu"] * normal
            shear = max(-limit, min(limit, d["kt"] * (z - slip)))
            new = z - shear / d["kt"]
            energy = (normal**2 - p**2) / (2 * k) + (shear**2 - t**2) / (2 * d["kt"])
            work = (normal + p) * (depth - closure) / 2
            if x == z:
                # Slip as the friction cone shrinks on unloading. Integrate
                # the linearly decreasing threshold over the sliding part.
                loss = abs(new - slip) * (abs(t) + abs(shear)) / 2
            else:
                sign = math.copysign(1, z - x)
                stick = min(abs(z - x), max(0, (limit - sign * t) / d["kt"]))
                work += stick * (sign * t + d["kt"] * stick / 2) + limit * (
                    abs(z - x) - stick
                )
                loss = abs(new - slip) * limit
            if abs(work - energy - loss) > 1e-9:
                raise ArithmeticError("balance")
            history.append(
                dict(
                    pressure=normal,
                    shear=shear,
                    opening=max(0, gap - y),
                    compression=depth,
                    dissipation=loss,
                    energyChange=energy,
                    work=work,
                    state=(
                        "open"
                        if not normal
                        else "slide" if abs(new - slip) > 1e-10 else "stick"
                    ),
                )
            )
            slip, x, t, p, closure = new, z, shear, normal, depth
        out.append(history)
    return out


def evaluate(d):
    if d == {"model": "as4-peek"}:
        from laminate_control import control

        return dict(input=d, laminate=control(flexibility), safety=None)
    if d["model"] == "pmma-ct":
        if set(d) != {"model"}:
            raise ValueError("fixed public specimen only")
        from notch_control import reference

        return dict(input=d, notch=reference(), safety=None)

    def positive(*fields):
        for key in fields:
            value = d[key]
            if not math.isfinite(value) or value <= 0:
                raise ValueError(key)

    if d["model"] == "strips":
        positive("E", "length", "kt", "area", "maxCompression")
        if len(d["gaps"]) * len(d["path"]) > 16384 or min(d["gaps"], default=0) < 0:
            raise ValueError("strip budget or initial overlap")
        if not math.isfinite(d["mu"]) or d["mu"] < 0 or not d["path"] or not d["gaps"]:
            raise ValueError("contact input")
        for value in [*d["gaps"], *(x for step in d["path"] for x in step)]:
            if not math.isfinite(value):
                raise ValueError("path")
        rows = contact(d, 8)
        steps = []
        for stage in zip(*rows):
            if max(s["compression"] for s in stage) > d["maxCompression"]:
                raise ValueError("compression limit")
            steps.append(
                {
                    key: d["area"] * sum(s[key] for s in stage)
                    for key in (
                        "pressure",
                        "shear",
                        "work",
                        "energyChange",
                        "dissipation",
                    )
                }
            )
        return dict(input=d, strips=rows, totalsNandNmm=steps, safety=None)
    if d["model"] != "cantilevers":
        raise ValueError("unsupported model")
    positive("E", "arm", "width", "crack", "GIc", "GIIc", "eta")
    if (
        not d["source"].strip()
        or d["loads"][0] < 0
        or not any(d["loads"])
        or not all(map(math.isfinite, d["loads"]))
    ):
        raise ValueError("crack data")
    return dict(
        input=d,
        front="straight, x=crack, full width",
        results=[crack(d, n, d["crack"] * da) for n in (4, 16) for da in (0.01, 0.005)],
        fatigue=None,
    )


if __name__ == "__main__":
    import sys

    if sys.argv[1:] == ["--stdin"]:
        try:
            print(json.dumps(evaluate(json.load(sys.stdin)), allow_nan=False))
        except (
            KeyError,
            ValueError,
            ArithmeticError,
            TypeError,
            IndexError,
            RuntimeError,
        ) as exc:
            print(json.dumps(dict(error=str(exc), safety=None, fatigue=None)))
            raise SystemExit(1)
        raise SystemExit(0)
    inputs = dict(
        model="strips",
        area=1,
        maxCompression=0.005,
        E=200000,
        length=20,
        kt=4000,
        mu=0.25,
        gaps=[0, 0.003],
        path=[[0.002, 0], [0.002, 0.01], [0, 0.01], [0.004, 0.01]],
    )
    rows = contact(inputs, 8)
    assert (
        abs(rows[0][1]["shear"] - 5) < 1e-7
        and rows[1][1]["state"] == "open"
        and abs(rows[1][-1]["pressure"] - 10) < 1e-7
    )
    print(json.dumps(evaluate(inputs)))
    for loads in ([50, 0], [0, 500], [50, 500]):
        d = dict(
            model="cantilevers",
            E=70000,
            width=20,
            arm=3,
            crack=20,
            loads=loads,
            GIc=0.3,
            GIIc=0.8,
            eta=1.5,
            source="synthetic N/mm",
        )
        print(json.dumps(evaluate(d)))
