"""Sufficient open-chord contact certificates over independent endpoint boxes."""

from fractions import Fraction as Q
from math import isfinite


def boxes(data):
    if not isinstance(data, list) or len(data) != 2:
        raise ValueError("two endpoint boxes required")
    result = []
    for row in data:
        if (
            not isinstance(row, list)
            or len(row) != 6
            or not all(
                type(v) in (int, float) and isfinite(v) and abs(v) <= 1e9 for v in row
            )
        ):
            raise ValueError("endpoint bounds")
        box = list(zip(map(Q, row[:3]), map(Q, row[3:])))
        if any(a > b for a, b in box):
            raise ValueError("reversed endpoint bounds")
        result.append(box)
    return result


def common_parameter(p, a, b, coordinates):
    """Isolate common roots in the open chord parameter for polynomial graphs.

    A varying projected coordinate is treated as an indeterminate. A common
    root must annul *all* its coefficients. If the GCD is constant, different
    chords can still have different roots: defer to quantification.
    """
    if len(p.net) + len(p.net[0]) > 26:
        return None
    (k,) = set(range(3)) - set(i for i, _, _ in coordinates)
    if a[k][0] != a[k][1] or b[k][0] != b[k][1]:
        return None
    try:
        import sympy as sp
    except ImportError:
        return None
    from wall_certificate import power_coefficients

    h, x, y = sp.symbols("h x y")
    uv = []
    for var, (i, c, d) in zip((x, y), coordinates):
        if a[i][0] != a[i][1] or b[i][0] != b[i][1]:
            uv.append(var)
        else:
            uv.append(((1 - h) * Q(a[i][0]) + h * Q(b[i][0]) - c) / d)
    # Exact homogeneous equation Z - height*W = 0.
    rows = [list(power_coefficients([Q(q[k]) for q in row])) for row in p.net]
    weights = [list(power_coefficients([Q(q[3]) for q in row])) for row in p.net]

    def expand(rows):
        return sum(
            c * uv[0] ** i * uv[1] ** j
            for j, col in enumerate(zip(*rows))
            for i, c in enumerate(power_coefficients(col))
            if c
        )

    residual = expand(rows) - ((1 - h) * Q(a[k][0]) + h * Q(b[k][0])) * expand(weights)
    gcd = sp.Poly(0, h, domain=sp.QQ)
    for coefficient in sp.Poly(residual, x, y).coeffs():
        gcd = gcd.gcd(sp.Poly(coefficient, h, domain=sp.QQ))
        if gcd.degree() == 0:
            return dict(reason="no graph contact") if not (set(uv) & {x, y}) else None
    if gcd.is_zero:
        return dict(method="continuous-graph", parameterOpen=["0", "1"])
    roots = [
        dict(interval=[str(lo), str(hi)], multiplicity=m)
        for (lo, hi), m in gcd.intervals(eps=sp.Rational(1, 10**16))
        if 0 < lo <= hi < 1
    ]
    if roots:
        return dict(method="common-polynomial", roots=roots, parameterOpen=["0", "1"])
    if not (set(uv) & {x, y}):
        # A bracketing interval touching an endpoint is not necessarily an
        # endpoint root. Exact root counts avoid mislabelling a near miss.
        endpoint_count = sum(gcd.eval(t) == 0 for t in (0, 1))
        if gcd.count_roots(0, 1) == endpoint_count:
            return dict(
                reason="endpoint contact only" if endpoint_count else "no graph contact"
            )
    return None


def prove(p, a, b, timeout=300):
    """A counterexample is one chord missing every retained witness.

    Endpoint coordinates are free (existential), the three root parameters
    are universally quantified in the negated formula. Only UNSAT is proof.
    The witness rectangle must lie wholly inside the trim. In particular a
    counterexample on a restricted rectangle never proves clearance.
    """
    if all(lo <= v and u <= hi for (lo, hi), (u, v) in zip(a, b)):
        return dict(reason="possible zero length chord")
    if not p.trim or not hasattr(p.trim, "inside") or not p.uv:
        return dict(reason="unknown trim")
    if len(p.net) * len(p.net[0]) > 100:
        return dict(reason="degree budget")
    l, r, s, t = map(Q, p.uv)

    def retained():
        for n in (1, 2, 4, 8):
            for i in range(n):
                for j in range(n):
                    for pad in (Q(0), Q(1, 1024), Q(1, 8)):
                        x, y, z, w = (
                            (i + pad) / n,
                            (i + 1 - pad) / n,
                            (j + pad) / n,
                            (j + 1 - pad) / n,
                        )
                        uv = (
                            l + (r - l) * x,
                            l + (r - l) * y,
                            s + (t - s) * z,
                            s + (t - s) * w,
                        )
                        if p.trim.inside(uv):
                            yield (x, y, z, w, uv)
                            break

    from itertools import islice

    try:
        import z3
    except ImportError:
        return dict(reason="solver unavailable")
    from wall_certificate import power_coefficients

    u, v, h = z3.Reals("u v h")
    constraints = []

    def endpoint(box, prefix):
        out = []
        for i, (lo, hi) in enumerate(box):
            if lo == hi:
                out.append(z3.RealVal(Q(lo)))
            else:
                x = z3.Real(prefix + str(i))
                constraints.extend((x >= Q(lo), x <= Q(hi)))
                out.append(x)
        return out

    def horner(coefficients, x):
        result = z3.RealVal(0)
        for c in reversed(list(coefficients)):
            result = result * x + c
        return result

    def polynomial(k):
        rows = [list(power_coefficients([Q(q[k]) for q in row])) for row in p.net]
        return z3.simplify(
            horner((horner(power_coefficients(col), u) for col in zip(*rows)), v)
        )

    start, end = endpoint(a, "a"), endpoint(b, "b")
    w = polynomial(3)
    xyz = [polynomial(i) for i in range(3)]
    # Eliminate affine coordinate parameters before nonlinear quantification.
    # This is an identity in u,v, not an approximation of a curved face.
    chord = [x + h * (y - x) for x, y in zip(start, end)]
    substitutions = []
    projected = []
    coordinates = []
    free = [h]
    for var in (u, v):
        for i, coord in enumerate(xyz):
            if not z3.is_rational_value(w):
                break
            f = z3.simplify(coord / w)
            c = z3.simplify(z3.substitute(f, (var, z3.RealVal(0))))
            d = z3.simplify(z3.substitute(f, (var, z3.RealVal(1))) - c)
            if not all(map(z3.is_rational_value, (c, d))) or d.as_fraction() == 0:
                continue
            if z3.is_true(z3.simplify(f == c + d * var, som=True)):
                coordinates.append((i, c.as_fraction(), d.as_fraction()))
                corners = [
                    (Q(e) - c.as_fraction()) / d.as_fraction() for e in (*a[i], *b[i])
                ]
                projected.extend([max(Q(0), min(corners)), min(Q(1), max(corners))])
                substitutions.append((var, (chord[i] - c) / d))
                break
        if not any(x.eq(var) for x, _ in substitutions):
            free.append(var)

    regions = []
    if len(projected) == 4:
        x, y, z, r1 = projected
        uv = (l + (r - l) * x, l + (r - l) * y, s + (t - s) * z, s + (t - s) * r1)
        if x <= y and z <= r1 and p.trim.inside(uv):
            regions = [(x, y, z, r1, uv)]
        common = common_parameter(p, a, b, coordinates)
        if common and "method" in common:
            # Isolate retained witnesses even when the endpoint boxes
            # themselves touch a trim loop or extend beyond the patch.
            witnesses = []
            roots = []
            for root in common.get("roots", [dict(interval=["1/2", "1/2"])]):
                extents = []
                for i, c, d in coordinates:
                    vals = [
                        ((1 - h0) * Q(x0) + h0 * Q(x1) - c) / d
                        for h0 in map(Q, root["interval"])
                        for x0 in a[i]
                        for x1 in b[i]
                    ]
                    extents.extend([min(vals), max(vals)])
                if min(extents) < 0 or max(extents) > 1:
                    continue
                x0, x1, y0, y1 = extents
                witness = (
                    l + (r - l) * x0,
                    l + (r - l) * x1,
                    s + (t - s) * y0,
                    s + (t - s) * y1,
                )
                if p.trim.inside(witness):
                    witnesses.append(list(map(str, witness)))
                    roots.append(root)
            if witnesses:
                if "roots" in common:
                    common["roots"] = roots
                return dict(proven=True, face=p.face, uvRegions=witnesses, **common)
        elif common and "reason" in common:
            return dict(proven=False, face=p.face, method="common-polynomial", **common)
    if not regions:
        regions = list(islice(retained(), 32))
    if not regions:
        return dict(reason="unverified trim rectangle")
    domain = z3.Or(
        *(z3.And(u >= x, u <= y, v >= z, v <= r1) for x, y, z, r1, _ in regions)
    )
    hit = z3.And(domain, w > 0, *(f == w * x for f, x in zip(xyz, chord)))
    hit = z3.simplify(z3.substitute(hit, *substitutions))
    for pad in (Q(1, 16), Q(0)):
        solver = z3.SolverFor("NRA")
        solver.set(timeout=timeout, rlimit=300000)
        root = z3.And(hit, h > pad, h < 1 - pad)
        solver.add(*constraints, z3.ForAll(free, z3.Not(root)))
        result = solver.check()
        if result == z3.unsat:
            return dict(
                proven=True,
                face=p.face,
                uvRegions=[list(map(str, row[-1])) for row in regions],
                parameterOpen=[str(pad), str(1 - pad)],
                method="quantified-rational",
            )
        if result == z3.unknown:
            return dict(method="quantified-rational", reason=solver.reason_unknown())
    return dict(method="quantified-rational", reason="not universal in retained boxes")


def inspect(patches, a, b, limit=8):
    envelope = [(min(x, u), max(y, v)) for (x, y), (u, v) in zip(a, b)]
    report = dict(
        attempts=[],
        proven=False,
        endpoints=[[list(map(str, pair)) for pair in box] for box in (a, b)],
    )
    for p in patches:
        if any(r < x or l > y for (l, r), (x, y) in zip(p.box, envelope)):
            continue
        if len(report["attempts"]) >= limit:
            report["reason"] = "patch budget"
            break
        row = (
            prove(p, a, b) if hasattr(p, "net") else dict(reason="non-polynomial patch")
        )
        report["attempts"].append(
            dict(face=p.face, **{k: v for k, v in row.items() if k != "face"})
        )
        if row.get("proven"):
            report["proven"] = True
            break
    if not report["proven"]:
        report.setdefault("reason", "no universal contact proved")
    return report
