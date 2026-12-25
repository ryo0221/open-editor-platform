"""Conditional whole-face Hausdorff bound for a regular three-sided STEP fillet."""

from fractions import Fraction as Q
import math
from mpmath import iv
from OCP.TopAbs import TopAbs_REVERSED
from OCP.BRep import BRep_Tool
from OCP.BRepTools import BRepTools
from wall_certificate import Patch, RoundPatch, exact_spline_patches, mul, uv_exclusion


def dot(a, b):
    return sum(x * y for x, y in zip(a, b))


def unit(x):
    length = iv.sqrt(dot(x, x))
    if not length.a > 0:
        raise ValueError("uncertain direction")
    return [u / length for u in x]


def interval(x):
    return tuple((-1) ** s * mant * Q(2) ** e for s, mant, e, _ in x._mpi_)


def hemisphere(face, center, pole):
    """Enclose the support in the open hemisphere and exclude radial folds."""
    geom = BRep_Tool.Surface_s(face.wrapped)
    sphere = geom.DynamicType().Name() == "Geom_SphericalSurface"
    if sphere:
        # Projection from an interior point of a sphere is a diffeomorphism.
        offset = [x - iv.mpf(y) for x, y in zip(center, geom.Location().Coord())]
        if not dot(offset, offset).b < geom.Radius() ** 2:
            return False
        pieces = [RoundPatch(geom, 0, False, BRepTools.UVBounds_s(face.wrapped))]
    elif geom.DynamicType().Name() == "Geom_BSplineSurface":
        trim = (
            uv_exclusion(face)
            if not (geom.IsUPeriodic() or geom.IsVPeriodic())
            else None
        )
        pieces = [
            Patch(net, 0, trim=trim, uv=uv) for net, uv in exact_spline_patches(geom)
        ]
    else:
        return False
    orig = list(map(interval, center))
    axis = list(map(interval, pole))
    budget = 2048
    # An inward face points toward the rolling center after STEP orientation.
    orientation = 1 if face.wrapped.Orientation() == TopAbs_REVERSED else -1
    while pieces:
        piece = pieces.pop()
        budget -= 1
        if not sphere and piece.trim and piece.trim(piece.uv):
            continue
        box = [(lo - v, hi - u) for (lo, hi), (u, v) in zip(piece.box, orig)]
        if sum(mul(s, t)[0] for s, t in zip(box, axis)) > 0:
            if sphere:
                continue
            # A consistent sign prevents a projected interior extremum
            # outside the triangle. Coefficient cones include the regular
            # one-sided limits at collapsed edges of a spherical patch.
            limits = [mul(s, t) for s, t in zip(box, piece.normal)]
            sign = int(sum(x for x, _ in limits) > 0) - int(
                sum(y for _, y in limits) < 0
            )
            if sign:
                if sign != orientation:
                    return False
                continue
        if piece.depth >= 14 or budget <= 0:
            return False
        pieces.extend(piece.children)
    return True


def surface_error(face, planes, center, r, radial, trim, normals=None):
    """Map both patches to a common plane, then bound the filled triangles.

    Precondition: one valid embedded closed disk bounded by the three tested
    arcs (edge geometry coincides with the face boundary). A radial error
    alone cannot exclude a missing region, a complementary cap or a hole.
    """
    if (
        trim is None
        or radial is None
        or not math.isfinite(trim + radial)
        or not (0 < r and 0 <= radial < r and 0 <= trim < r)
        or len(face.Wires()) != 1
        or len(face.Edges()) != 3
        or len(face.Vertices()) != 3
        or not face.isValid()
    ):
        return None
    try:
        directions = normals or [
            list(map(iv.mpf, f.normalAt().toTuple())) for f in planes
        ]
        normal = [unit([-x for x in n]) for n in directions]
        h = unit([sum(row) for row in zip(*normal)])
        m = min(dot(h, n).a for n in normal)
        # X -> (X-C)/dot(h,X-C) sends the ideal minor arcs to straight
        # segments. For an actual arc point within e of an ideal point
        # its projected separation is <= e(1+1/m)/(r*m-e).
        if not m > 0 or not (iv.mpf(r) * m - iv.mpf(trim)).a > 0:
            return None
        gap = iv.mpf(trim) * (1 + 1 / m) / (iv.mpf(r) * m - iv.mpf(trim))
        # The actual boundary loop has one arc per side, in one of the
        # two cyclic orders. Homotope each projected arc to its segment
        # inside that segment's convex gap-neighborhood. Winding covers
        # all ideal points more than gap from the boundary. The others
        # are at most 2*gap from the actual boundary. In the other
        # direction absence of folds puts the patch inside the convex
        # hull of the projected boundary. Normalization is 1-Lipschitz
        # on dot(h,x)=1. Add the radial deviation at matching directions.
        factor = 2 * gap
        if not hemisphere(face, center, h):
            # A folded interior can also be bounded directly. The boundary
            # winding argument for coverage of the ideal disk still applies.
            from corner_cone import projected_gap

            direct = projected_gap(face, center, h, normal)
            if direct is None:
                return None
            factor = max(factor.b, direct)
        error = iv.mpf(radial) + iv.mpf(r) * factor
        return math.nextafter(float(error.b), math.inf)
    except (ArithmeticError, ValueError, RuntimeError):
        return None
