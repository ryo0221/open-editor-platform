"""Independent PMMA compact-tension comparison. No calibration of steel strength.

Source: https://doi.org/10.3390/polym13173017, sections 2–4, tables 1 and 2.
Use the paper's reported critical distance directly. Its printed toughness
unit and the numerical length in eq. (9) are inconsistent.
"""

import json
import math
import numpy as np
import ngsolve as n
from netgen.occ import WorkPlane, OCCGeometry

E, NU, THICKNESS = 2900.0, 0.38, 5.0
DISTANCE, STRENGTH = 0.35, 26.5
LOADS = {
    (15, 2.5): [111, 155, 148],
    (15, 3.0): [155, 154, 147],
    (30, 2.5): [144, 124, 110],
    (30, 3.0): [166, 145, 151],
}


def specimen(angle, radius, h, hole, width=30.0, *, legacy=False):
    # Figure 1 measures a from the loading line to the deepest point
    # of the notch, not its centre. Preserve the earlier interpretation
    # only as a separate geometry sensitivity experiment.
    tip = width / 2
    origin = tip if legacy else tip - radius
    field = WorkPlane().MoveTo(-5, -15).Rectangle(width + 5, 30).Face()
    slope = math.tan(math.radians(angle / 2))
    # Assume a 10 mm wide slot where the flanks meet the grip.
    left = max(-6.0, origin - 5.0 / slope) if not legacy else -6.0
    mouth = (origin - left) * slope
    slot = WorkPlane().MoveTo(-6, -mouth)
    if left > -6:
        slot = slot.LineTo(left, -mouth)
    slot = slot.LineTo(origin, 0).LineTo(left, mouth)
    if left > -6:
        slot = slot.LineTo(-6, mouth)
    slot = slot.Close().Face()
    field = field - slot
    if radius:
        field = field - WorkPlane().MoveTo(origin, 0).Circle(radius).Face()
    for y in [-9.0, 9.0]:
        field = field - WorkPlane().MoveTo(0, y).Circle(hole).Face()
    for e in field.edges:
        x, y, _ = e.center
        if abs(x) < 1.0e-8 and abs(abs(y) - 9) < 1.0e-8:
            e.name = "fixed" if y < 0 else "pull"
            e.maxh = 0.5
        if abs(x - origin) < 4 and abs(y) < 4:
            e.maxh = h
    for p in field.vertices:
        x, y, _ = p.center
        if abs(x - origin) < 4 and abs(y) < 4:
            p.maxh = h
    mesh = n.Mesh(OCCGeometry(field, dim=2).GenerateMesh(maxh=1.5, grading=0.25))
    mesh.Curve(3)
    for bc in ("pull", "fixed"):
        circumference = n.Integrate(1, mesh, definedon=mesh.Boundaries(bc))
        if abs(circumference / (2 * np.pi * hole) - 1) > 1.0e-4:
            raise ValueError("grip area")
    V = n.VectorH1(mesh, order=2, dirichlet="fixed")
    u, v = V.TnT()

    def stress(w):
        strain = n.Sym(n.Grad(w))
        return E / (1 + NU) * (strain + NU / (1 - NU) * n.Trace(strain) * n.Id(2))

    K = n.BilinearForm(V, symmetric=True)
    K += n.InnerProduct(stress(u), n.Sym(n.Grad(v))) * THICKNESS * n.dx
    F = n.LinearForm(V)
    F += v[1] / circumference * n.ds("pull")
    K.Assemble()
    F.Assemble()
    d = n.GridFunction(V)
    d.vec.data = K.mat.Inverse(V.FreeDofs(), inverse="sparsecholesky") * F.vec
    residual = F.vec.CreateVector()
    residual.data = K.mat * d.vec - F.vec
    unit = n.GridFunction(V)
    unit.Set(n.CF((0, 1)))
    reaction = float(n.InnerProduct(residual, unit.vec))
    if abs(reaction + 1) > 1.0e-6:
        raise ValueError("reaction")
    x = origin + radius + DISTANCE
    tensor = stress(d)
    t = np.asarray(tensor(mesh(x, 0))).reshape(2, 2)
    # MTS at the prescribed distance outside the root. Scan both
    # lobes, without treating a single off-axis maximum as a branch.
    angles = np.arange(-120.0, 120.01, 0.5) if radius else [0.0]
    samples = []
    for deg in angles:
        c, s = math.cos(math.radians(deg)), math.sin(math.radians(deg))
        point = (origin + (radius + DISTANCE) * c, (radius + DISTANCE) * s)
        tau = np.array([-s, c])
        sigma = np.asarray(tensor(mesh(*point))).reshape(2, 2)
        samples.append(float(tau @ sigma @ tau))
    peak = int(np.argmax(samples))
    if peak in (0, len(samples) - 1) and radius:
        raise ValueError("angular range unresolved")
    if t[1, 1] <= 0:
        raise ValueError("notch stress")
    p, q = np.linalg.eigvalsh(t)
    return dict(
        h=h,
        triangles=mesh.ne,
        reactionN=reaction,
        xMm=x,
        centerMm=origin,
        tipMm=origin + radius,
        maxHoopMPaPerN=samples[peak],
        angleDeg=float(angles[peak]),
        angularLoadN=STRENGTH / samples[peak],
        hoopMPaPerN=float(t[1, 1]),
        principalMPaPerN=float(q),
        vmMPaPerN=float(np.sqrt(p * p + q * q - p * q)),
        pointLoadN=float(STRENGTH / t[1, 1]),
    )


def check(angle, radius, hole):
    rows = [
        specimen(angle, radius, h, hole) for h in [0.30, 0.18, 0.11, 0.07, 0.045, 0.03]
    ]
    values = np.array(
        [
            [row[k] for k in ("vmMPaPerN", "principalMPaPerN", "hoopMPaPerN")]
            for row in rows
        ]
    )
    changes = abs(values[:-1] / values[1:] - 1).max(axis=1)
    loads = LOADS.get((angle, radius))
    return dict(
        angleDeg=angle,
        radiusMm=radius,
        assumedHoleRadiusMm=hole,
        levels=rows,
        maximumRelativeChanges=changes.tolist(),
        converged=bool(np.all(changes[-2:] <= 0.02)),
        experimentalN=loads,
        meanDeviation=(
            float(rows[-1]["pointLoadN"] / np.mean(loads) - 1) if loads else None
        ),
        safety=None,
    )


def metadata():
    return dict(
        doi="10.3390/polym13173017",
        material="PMMA",
        EMPa=E,
        nu=NU,
        thicknessMm=THICKNESS,
        criticalDistanceMm=DISTANCE,
        criticalMPa=STRENGTH,
        notchDepthMm=15.0,
        depthReference="deepest point, Fig. 1",
        assumedPinCentersMm=[[0, 9], [0, -9]],
        assumptions="plane stress, uniform total 1 N over upper bore, fixed lower bore, left edge x=-5 mm, room temperature, CT only",
        scope="Stress at a fixed distance, not a sharp peak or a structural allowable.",
    )


# Table 2. Independent peak loads and unsigned initiation angles, three repeats.
DCB = {
    (90, 15, 2.5): ([67, 59, 51], [74, 63, 72]),
    (90, 15, 3.0): ([75, 79, 65], [68, 70, 69]),
    (90, 30, 2.5): ([79, 68, 84], [73, 65, 76]),
    (90, 30, 3.0): ([79, 86, 84], [65, 69, 64]),
    (150, 15, 2.5): ([43, 48, 59], [76, 75, 71]),
    (150, 15, 3.0): ([52, 49, 43], [73, 76, 69]),
    (150, 30, 2.5): ([45, 53, 46], [76, 71, 71]),
    (150, 30, 3.0): ([43, 40, 46], [71, 68, 72]),
}


def dcb(width, angle, radius):
    loads, angles = DCB[width, angle, radius]
    levels = [
        specimen(angle, radius, h, 3.0, width) for h in (0.22, 0.135, 0.085, 0.055)
    ]
    changes = [
        abs(a["angularLoadN"] / b["angularLoadN"] - 1)
        for a, b in zip(levels, levels[1:])
    ]
    final = levels[-1]
    return dict(
        widthMm=width,
        notchDepthMm=width / 2,
        radiusMm=radius,
        openingDeg=angle,
        assumedHoleRadiusMm=3.0,
        assumedMaximumSlotMm=10.0,
        levels=levels,
        experimentalN=loads,
        experimentalDeg=angles,
        relativeChanges=changes,
        loadConverged=max(changes[-2:]) <= 0.02,
        relativeLoadError=final["angularLoadN"] / (sum(loads) / 3) - 1,
        angleErrorDeg=abs(final["angleDeg"]) - sum(angles) / 3,
        scope="Plane stress, fixed lower bore and uniform 1 N upper bore load. Unsigned lobe angle at maximum hoop stress, no prediction of branch side.",
        safety=None,
    )


def reference():
    n.SetNumThreads(1)
    return dict(
        material=metadata(),
        dcb=[dcb(*case) for case in DCB],
        specimens=[
            check(*pair, hole) for pair in [*LOADS, (30, 0)] for hole in (2.5, 3.0)
        ],
        safety=None,
        peakSafety=None,
    )


if __name__ == "__main__":
    n.SetNumThreads(1)
    print(json.dumps(metadata()), flush=True)
    for pair in [*LOADS, (30, 0)]:
        for hole in [2.5, 3.0]:
            row = check(*pair, hole)
            print(json.dumps(row, allow_nan=False), flush=True)
            if not row["converged"]:
                raise ValueError("notch resolution")
