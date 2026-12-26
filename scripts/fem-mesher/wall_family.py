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


def swept_graph(p, a, b):
    """Common graph level along a transverse strip, with chord-dependent t.

    A level is attained across an entire isoparametric line iff every
    Bernstein coefficient in the other direction vanishes there. Work
    directly in this basis, avoiding a dense bivariate power expansion.
    """
    from wall_certificate import power_coefficients
    from itertools import permutations

    try:
        import sympy as sp
    except ImportError:
        return None
    m, n = len(p.net) - 1, len(p.net[0]) - 1
    if min(m, n) < 1 or max(m, n) > 64 or (m + 1) * (n + 1) > 2048:
        return None
    w = Q(p.net[0][0][3])
    if w <= 0 or any(q[3] != w for row in p.net for q in row):
        return None

    def axis(k, along):
        c = Q(p.net[0][0][k]) / w
        d = Q(p.net[m if along else 0][0 if along else n][k]) / w - c
        if d and all(
            q[k] == w * (c + d * (Q(i, m) if along else Q(j, n)))
            for i, row in enumerate(p.net)
            for j, q in enumerate(row)
        ):
            return c, d

    for i, j, k in permutations(range(3)):
        if not a[k][0] == a[k][1] == b[k][0] == b[k][1]:
            continue
        for along in (True, False):
            x, y = axis(i, along), axis(j, not along)
            if not x or not y:
                continue
            start, end = [
                sorted((Q(v) - x[0]) / x[1] for v in box[i]) for box in (a, b)
            ]
            if not (start[1] < end[0] or end[1] < start[0]):
                continue
            cross = [(Q(v) - y[0]) / y[1] for v in (*a[j], *b[j])]
            if min(cross) < 0 or max(cross) > 1:
                continue
            z = sp.Symbol("z")
            g = sp.Poly(0, z, domain=sp.QQ)
            for row in (zip(*p.net) if along else p.net):
                co = list(power_coefficients([Q(q[k]) - Q(a[k][0]) * w for q in row]))
                g = g.gcd(sp.Poly.from_list(co[::-1], z, domain=sp.QQ))
                if g.degree() == 0:
                    break
            if g.is_zero:
                left = max(Q(0), min(start[1], end[1]))
                right = min(Q(1), max(start[0], end[0]))
                if left >= right:
                    continue
                roots = [(((left + right) / 2,) * 2, None)]
            else:
                roots = g.intervals(eps=sp.Rational(1, 10**18))
            for (lo, hi), mult in roots:
                if not 0 <= lo <= hi <= 1:
                    continue
                ts = [
                    (Q(v) - s) / (e - s) for v in (lo, hi) for s in start for e in end
                ]
                if not 0 < min(ts) <= max(ts) < 1:
                    continue
                spans = [(Q(lo), Q(hi)), (min(cross), max(cross))]
                if not along:
                    spans.reverse()
                region = tuple(
                    Q(p.uv[h]) + (Q(p.uv[h + 1]) - Q(p.uv[h])) * v
                    for h, span in zip((0, 2), spans)
                    for v in span
                )
                if p.trim.inside(region):
                    result = dict(
                        proven=True,
                        face=p.face,
                        method="swept-graph",
                        parameterOpen=["0", "1"],
                        uvRegions=[list(map(str, region))],
                        sweepAxis=i,
                        levelInterval=[str(lo), str(hi)],
                        contactRange=list(map(str, (min(ts), max(ts)))),
                    )
                    if mult:
                        result["roots"] = [
                            dict(
                                interval=result["contactRange"], multiplicity=int(mult)
                            )
                        ]
                    return result


def plane_sections(rows, corners):
    """Isolate whole isocurves in the plane of a non-collinear chord family.

    All cross-direction homogeneous coefficients must vanish at the
    same parameter. Isolate the exact GCD, then enclose the full strip
    to prove the trim and endpoint signs even at irrational roots.
    """
    from wall_certificate import power_coefficients, trim_interval

    try:
        import sympy as sp
    except ImportError:
        return
    origin = corners[0]
    diffs = [tuple(x - y for x, y in zip(pt, origin)) for pt in corners]
    d = diffs[-1]
    for v in diffs:
        n = [d[i] * v[j] - d[j] * v[i] for i, j in ((1, 2), (2, 0), (0, 1))]
        if any(n):
            break
    if not any(n) or any(sum(x * y for x, y in zip(v, n)) for v in diffs):
        return
    axis = max(range(3), key=lambda k: abs(n[k]))
    z = sp.Symbol("z")
    g = sp.Poly(0, z, domain=sp.QQ)
    for row in rows:
        offsets = [
            sum(n[k] * (Q(q[k]) - origin[k] * Q(q[3])) for k in range(3)) for q in row
        ]
        g = g.gcd(
            sp.Poly.from_list(list(power_coefficients(offsets))[::-1], z, domain=sp.QQ)
        )
        if g.degree() == 0:
            return
    if g.is_zero:
        return
    for (lo, hi), m in g.intervals(eps=sp.Rational(1, 10**16))[:16]:
        lo, hi = Q(lo), Q(hi)
        if not 0 < lo <= hi < 1:
            continue
        if lo == hi:
            lines = [[trim_interval(row, Q(0), lo)[-1] for row in rows]]
        else:
            lines = list(zip(*(trim_interval(row, lo, hi) for row in rows)))
        yield lo, hi, lines, [axis], dict(
            sectionInterval=[str(lo), str(hi)], sectionMultiplicity=int(m)
        )


def retained_slice(p, a, b):
    """Certify an open hit by a rational isocurve without solving for its roots.

    When every chord is in a common plane, an isocurve
    contained in that plane must cross each supporting line if its ends
    straddle it. The signed area is multi-affine in the two endpoints, so
    corner signs suffice. The whole curve must lie strictly between the
    endpoint slabs and be retained by the trim.
    """
    from itertools import product
    from wall_certificate import trim_interval

    if len(p.net) * len(p.net[0]) > 4096:
        return None
    corners = list(product(*a)) + list(product(*b))
    origin = corners[0]
    direction = [y - x for x, y in zip(origin, corners[-1])]

    def projection_axes(line):
        # Project only along axes transverse to the exact common plane.
        # The rational curve is inside the span of its Euclidean poles.
        vectors = [tuple(x - o for x, o in zip(point, origin)) for point in corners]
        vectors.extend(
            tuple(Q(q[k]) / q[3] - origin[k] for k in range(3)) for q in line
        )
        for v in vectors:
            n = [
                direction[i] * v[j] - direction[j] * v[i]
                for i, j in ((1, 2), (2, 0), (0, 1))
            ]
            if any(n):
                if any(sum(x * y for x, y in zip(n, d)) for d in vectors):
                    return []
                return [i for i in range(3) if n[i]]
        return range(3)  # all points on the supporting line

    for flip in (False, True):
        rows = p.net if flip else list(zip(*p.net))
        if len(rows[0]) > 96:
            continue

        def candidates():
            for h in (Q(1, 2), Q(1, 4), Q(3, 4)):
                line = [trim_interval(row, Q(0), h)[-1] for row in rows]
                yield h, h, [line], projection_axes(line), {}
            yield from plane_sections(rows, corners)

        for lo, hi, lines, axes, details in candidates():
            if any(q[3] <= 0 for line in lines for q in line):
                continue
            for level in axes:
                i, j = [k for k in range(3) if k != level]
                for pad in (Q(0), Q(1, 128), Q(1, 8)):
                    curves = [trim_interval(line, pad, 1 - pad) for line in lines]
                    if not any(
                        all(
                            s[k][1] * q[3] < q[k] < t[k][0] * q[3]
                            for curve in curves
                            for q in curve
                        )
                        for k in (i, j)
                        for s, t in ((a, b), (b, a))
                    ):
                        continue

                    def signs(q):
                        x, y = Q(q[i]) / q[3], Q(q[j]) / q[3]
                        return [
                            (u - r) * (y - s) - (v - s) * (x - r)
                            for r, s, u, v in product(a[i], a[j], b[i], b[j])
                        ]

                    left, right = (
                        [s for curve in curves for s in signs(curve[idx])]
                        for idx in (0, -1)
                    )
                    if not (
                        max(left) <= 0 <= min(right) or max(right) <= 0 <= min(left)
                    ):
                        continue
                    spans = [(lo, hi), (pad, 1 - pad)]
                    if flip:
                        spans.reverse()
                    uv = tuple(
                        Q(p.uv[k]) + (Q(p.uv[k + 1]) - Q(p.uv[k])) * s
                        for k, span in zip((0, 2), spans)
                        for s in span
                    )
                    if p.trim.inside(uv):
                        return dict(
                            proven=True,
                            method="retained-isocurve",
                            **details,
                            face=p.face,
                            uvRegions=[list(map(str, uv))],
                            parameterOpen=["0", "1"],
                        )
    return None


def prove(p, a, b, timeout=300):
    from wall_certificate import fixed_chord_contact

    result = _family_proof(p, a, b, timeout)
    if (
        result.get("proven")
        or not p.uv
        or not p.trim
        or result.get("reason")
        in (
            "possible zero length chord",
            "endpoint contact only",
            "no graph contact",
            "unknown trim",
        )
        or result.get("missedChordMm")
    ):
        return result
    evidence = {}
    if fixed_chord_contact(p, a, b, evidence):
        return dict(
            proven=True,
            face=p.face,
            method="shared-open-chord",
            parameterOpen=["0", "1"],
            priorAttempt=result,
            **evidence,
        )
    return result


def _family_proof(p, a, b, timeout):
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
    from wall_contact import (
        bivariate_contact,
        plane_miss,
        space_contact,
        graph_miss,
        graph_contact,
    )

    missed = plane_miss(p.net, a, b)
    if missed:
        return missed
    if (
        len(p.net) * len(p.net[0]) > 100
        or len(p.net) + len(p.net[0]) > 26
        or sum(lo != hi for lo, hi in (*a, *b)) >= 3
    ):
        result = swept_graph(p, a, b)
        if result:
            return result

    if len(p.net) * len(p.net[0]) > 100:
        return (
            retained_slice(p, a, b)
            or graph_contact(p, a, b)
            or bivariate_contact(p, a, b)
            or space_contact(p, a, b)
            or graph_miss(p, a, b)
            or dict(reason="degree budget or no retained contact enclosure")
        )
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
        return space_contact(p, a, b) or dict(reason="solver unavailable")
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
    missed = graph_miss(p, a, b)
    if missed:
        return missed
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
            return (
                graph_contact(p, a, b)
                or retained_slice(p, a, b)
                or bivariate_contact(p, a, b)
                or space_contact(p, a, b)
                or dict(method="quantified-rational", reason=solver.reason_unknown())
            )
    # SAT only refutes universality on the selected witness boxes. A
    # different retained region may still contain all moving contacts.
    return space_contact(p, a, b) or dict(
        method="quantified-rational", reason="not universal in retained boxes"
    )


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


def rational_anchor(p):
    """One exact retained boundary point, independent of normal or graph axes."""
    from math import comb

    if not hasattr(p, "net") or not p.uv or not hasattr(p.trim, "inside"):
        return None
    l, r, b, t = map(Q, p.uv)
    u, v = (l + r) / 2, (b + t) / 2
    if not p.trim.inside((u, u, v, v)):
        return None
    m, n = len(p.net) - 1, len(p.net[0]) - 1
    # The common power of two divides out in homogeneous coordinates.
    sums = [Q(0)] * 4
    for i, row in enumerate(p.net):
        for j, pole in enumerate(row):
            c = comb(m, i) * comb(n, j)
            for k, val in enumerate(pole):
                sums[k] += c * Q(val)
    if sums[3] > 0:
        return tuple(x / sums[3] for x in sums[:3])


def rectangle_point(p, box):
    """A point on an exact, entirely retained, possibly sheared rectangle."""

    def dot(u, v):
        return sum(s * r for s, r in zip(u, v))

    o = p.net[0][0][:3]
    x, y = [[s - r for s, r in zip(q, o)] for q in (p.net[1][0], p.net[0][1])]
    xx, yy, xy = dot(x, x), dot(y, y), dot(x, y)
    det = xx * yy - xy * xy
    if det <= 0:
        return None
    c = [(l + r) / 2 - t for (l, r), t in zip(box, o)]
    u = max(Q(0), min(Q(1), (dot(c, x) * yy - dot(c, y) * xy) / det))
    v = max(Q(0), min(Q(1), (dot(c, y) * xx - dot(c, x) * xy) / det))
    return tuple(r + u * s + v * w for r, s, w in zip(o, x, y))


def adaptive_gap(patches, a, b, remaining):
    """Certify an exterior section in a gap missed by fixed stations.

    For each possible boundary-free interval, try its midpoint. An actual
    point on a retained face bounds the distance to the nearest boundary,
    often much more tightly than the distance to a chord endpoint.
    """
    result = section_side(patches, a, b, adaptive_budget=remaining)
    if result["status"] == "exterior":
        return Q(result["parameter"])
    return None


def section_side(patches, a, b, budget=12000, *, adaptive_budget=None):
    """Certify a whole chord envelope in material or a shared exterior slice.

    A projected point on a retained plane gives a distance upper bound.
    It need not be nearest. All other surfaces, including curved cavities,
    compete in the closest-point exclusion. No chord endpoint assumption.
    """
    from itertools import product
    import cadquery as cq
    from OCP.BRep import BRep_Tool
    from wall_certificate import exterior_box, uv_exclusion, clear_parameters

    def dot(a, b):
        return sum(u * v for u, v in zip(a, b))

    planes = []
    # For global exclusions require exact agreement with a planar
    # enclosure used in the opposing-pair proof.
    ranges = {}
    if adaptive_budget is not None:
        for p in patches:
            ranges.setdefault(p.face, []).append(p.box)
    for face_id, face in enumerate(cq.Shape.cast(patches.solid).Faces(), 1):
        geom = BRep_Tool.Surface_s(face.wrapped)
        if geom.DynamicType().Name() != "Geom_Plane":
            continue
        pos = geom.Position()
        o, x, y = [
            tuple(map(Q, v.Coord()))
            for v in (pos.Location(), pos.XDirection(), pos.YDirection())
        ]
        if adaptive_budget is not None:
            if not any(
                x[i] == y[i] == 0
                and all(row[i] == (o[i], o[i]) for row in ranges[face_id])
                for i in range(3)
            ):
                continue
        xx, xy, yy = dot(x, x), dot(x, y), dot(y, y)
        det = xx * yy - xy * xy
        if not det:
            continue
        dual = [
            tuple((yy * u - xy * v) / det for u, v in zip(x, y)),
            tuple((xx * v - xy * u) / det for u, v in zip(x, y)),
        ]
        planes.append((face_id, face, o, x, y, dual))
    remaining = [budget] if adaptive_budget is None else adaptive_budget
    trims = {}
    anchors = {}

    def bound(box):
        rows = []
        best = None
        for p in patches:
            if getattr(p, "retained_rectangle", False):
                remaining[0] -= 1
                if remaining[0] < 0:
                    return None
                pt = rectangle_point(p, box)
                if pt is not None:
                    hi = sum(
                        max((x - z) ** 2 for x in span) for span, z in zip(box, pt)
                    )
                    if best is None or hi < best[0]:
                        best = hi, p.face
        for face_id, face, o, x, y, dual in planes:
            if remaining[0] <= 0:
                return None
            remaining[0] -= 1
            values = []
            for pt in product(*box):
                r = [c - d for c, d in zip(pt, o)]
                u, v = [dot(t, r) for t in dual]
                dist = sum((c - u * i - v * j) ** 2 for c, i, j in zip(r, x, y))
                values.append((u, v, dist))
            us, vs, ds = zip(*values)
            rows.append((max(ds), face_id, face, (min(us), max(us), min(vs), max(vs))))
        for d, index, face, uv in sorted(rows):
            if best and best[0] <= d:
                return best
            if index not in trims:
                trims[index] = uv_exclusion(face)
            test = trims[index]
            if test and test.inside(uv):
                return d, index
        # No planar projection. An arbitrary retained rational surface
        # point still bounds the nearest distance from every box point.
        for i, p in enumerate(patches):
            if remaining[0] <= 0:
                break
            remaining[0] -= 1
            if i not in anchors:
                anchors[i] = rational_anchor(p)
            point = anchors[i]
            if point is None:
                continue
            d = sum(max((Q(x) - z) ** 2 for x in span) for span, z in zip(box, point))
            if best is None or d < best[0]:
                best = d, p.face
        return best

    def check(box, interior, depth):
        anchor = bound(box)
        if not anchor:
            return False
        dist, _ = anchor
        # The existing chord test uses a strict limit, include equality.
        if exterior_box(
            box, patches, dist + Q(1, 10**24), remaining, interior=interior
        ):
            return True
        if not depth or remaining[0] <= 0:
            return False
        k = max(range(3), key=lambda i: box[i][1] - box[i][0])
        lo, hi = box[k]
        if lo == hi:
            return False
        mid = (lo + hi) / 2
        return all(
            check(box[:k] + [span] + box[k + 1 :], interior, depth - 1)
            for span in ((lo, mid), (mid, hi))
        )

    hull = [(min(l, x), max(r, y)) for (l, r), (x, y) in zip(a, b)]
    if adaptive_budget is None and check(hull, True, 2):
        return dict(status="material", scope="closed-envelope")

    if adaptive_budget is None:
        disjoint = any(hi < u or lo > v for (lo, hi), (u, v) in zip(a, b))
        if (
            disjoint
            and next(clear_parameters(a, b, patches, remaining, whole_open=True), None)
            is not None
        ):
            # The image of A x B x (0,1) under linear interpolation is
            # connected. Once the entire open family misses the boundary,
            # one certified interior point determines its side.
            center = [((l + r + x + y) / 4,) * 2 for (l, r), (x, y) in zip(a, b)]
            evidence = dict(status="material", scope="open-segments", parameter="1/2")
            if check(center, True, 0):
                return evidence
            # At reentrant lips a nearest-point cone can be inconclusive.
            # Transport from an independently certified point along a
            # second clear segment, with the same finite traversal budget.
            for k in range(3):
                lo = min(p.box[k][0] for p in patches)
                hi = max(p.box[k][1] for p in patches)
                for stop in ((lo + 7 * hi) / 8, (7 * lo + hi) / 8):
                    if remaining[0] <= 0:
                        break
                    anchor = center.copy()
                    anchor[k] = (stop, stop)
                    if (
                        stop != center[k][0]
                        and next(
                            clear_parameters(
                                center, anchor, patches, remaining, whole_open=True
                            ),
                            None,
                        )
                        is not None
                        and check(anchor, True, 0)
                    ):
                        return dict(**evidence, anchorMm=[str(x) for x, _ in anchor])

    def stations():
        if adaptive_budget is None:
            yield from (Q(1, 2), Q(1, 4), Q(3, 4))
        yield from clear_parameters(a, b, patches, remaining)

    for t in stations():
        if remaining[0] <= 0:
            break
        box = [
            ((1 - t) * l + t * x, (1 - t) * r + t * y) for (l, r), (x, y) in zip(a, b)
        ]
        if check(box, False, 3):
            return dict(status="exterior", parameter=str(t))
    return dict(
        status="unresolved",
        reason="budget" if remaining[0] <= 0 else "no separating section",
    )
