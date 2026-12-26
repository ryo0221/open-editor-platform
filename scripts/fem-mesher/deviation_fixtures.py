"""OCCT round trips shared by deviation tests and the measurement runner."""

import cadquery as cq
from OCP.gp import gp_Pnt, gp_Pnt2d
from OCP.TColgp import TColgp_Array2OfPnt, TColgp_Array1OfPnt2d
from OCP.TColStd import TColStd_Array2OfReal, TColStd_Array1OfReal
from OCP.Geom import Geom_BezierSurface
from OCP.Geom2d import Geom2d_BezierCurve
from OCP.BRepBuilderAPI import (
    BRepBuilderAPI_MakeEdge,
    BRepBuilderAPI_MakeFace,
    BRepBuilderAPI_MakeWire,
)
from OCP.BRepLib import BRepLib


def model(path, h=1, curved=True):
    pts = TColgp_Array2OfPnt(1, 3, 1, 2)
    ws = TColStd_Array2OfReal(1, 3, 1, 2)
    for i in (1, 2, 3):
        for j in (1, 2):
            pts.SetValue(i, j, gp_Pnt(i - 2, j - 1, h if i == 2 else 0))
            ws.SetValue(i, j, 2 if i == 2 else 1)
    surface = Geom_BezierSurface(pts, ws)
    wire = BRepBuilderAPI_MakeWire()
    for row in [
        [(0, 0), (1, 0)],
        [(1, 0), (1, 1)],
        [(1, 1), (0.5, 0.5), (0, 1)] if curved else [(1, 1), (0, 1)],
        [(0, 1), (0, 0)],
    ]:
        ps = TColgp_Array1OfPnt2d(1, len(row))
        weights = TColStd_Array1OfReal(1, len(row))
        for k, (x, y) in enumerate(row, 1):
            ps.SetValue(k, gp_Pnt2d(x, y))
            weights.SetValue(k, 2 if k == 2 and len(row) == 3 else 1)
        wire.Add(
            BRepBuilderAPI_MakeEdge(Geom2d_BezierCurve(ps, weights), surface).Edge()
        )
    f = BRepBuilderAPI_MakeFace(surface, wire.Wire(), True).Face()
    BRepLib.BuildCurves3d_s(f)
    cq.Face(f).exportStep(str(path))


def curved_fixtures(folder):
    model(folder / "spline", 0, False)
    model(folder / "cut", 0, True)
    model(folder / "bow", 0.375, True)
    model(folder / "full-bow", 0.375, False)
    identity_fixtures(folder)


def identity_fixtures(folder):
    from OCP.Geom import Geom_BSplineSurface
    from OCP.TColStd import TColStd_Array1OfInteger

    def array(kind, values):
        a = kind(1, len(values))
        for i, value in enumerate(values, 1):
            a.SetValue(i, value)
        return a

    pts = TColgp_Array2OfPnt(1, 14, 1, 2)
    for i in range(14):
        for j in range(2):
            pts.SetValue(i + 1, j + 1, gp_Pnt(i / 13, j, 0))
    s = Geom_BSplineSurface(
        pts,
        array(TColStd_Array1OfReal, [0, 0.17, 0.31, 0.62, 1]),
        array(TColStd_Array1OfReal, [0, 1]),
        array(TColStd_Array1OfInteger, [11, 1, 1, 1, 11]),
        array(TColStd_Array1OfInteger, [2, 2]),
        10,
        1,
    )
    cq.Face(BRepBuilderAPI_MakeFace(s, 1e-7).Face()).exportStep(
        str(folder / "degree10")
    )
    model(folder / "single", 0.375, False)
    face = cq.importers.importStep(str(folder / "single")).val()
    cq.Compound.makeCompound([face, face.copy()]).exportStep(str(folder / "double"))
