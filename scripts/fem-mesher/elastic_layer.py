"""Two P1 cores, prescribed gross rotations, small elastic increments.
Reference OCC gaps and normals, work-conjugate surface load transfer.
"""

import gmsh
import numpy as np
from scipy.sparse import csr_matrix
from scipy.sparse.linalg import factorized
from scipy.spatial import cKDTree
from assembly import stiffness
from contact_search import require, surfaces, closest


class Core:
    def __init__(self, m, solid, mat, box, R, O, coords):
        tet = m.mesh.getElementsByType(4, solid[1])[1].reshape(-1, 4)
        tags, index = np.unique(tet, return_inverse=True)
        require(4 <= len(tags) <= 5000, "elastic node budget")
        x = np.array([coords[i] for i in tags])
        from release_motion import mass

        self.mass = (
            mass(x, index.reshape(-1, 4), mat["density"]) if "density" in mat else None
        )
        self.cells = index.reshape(-1, 4)
        pts = x[self.cells]
        self.elementMass = (
            np.linalg.det(pts[:, 1:] - pts[:, :1]) * mat.get("density", 0) / 6
        )
        self.x = x
        self.mat = mat
        self.K = stiffness(x, index.reshape(-1, 4), mat)
        bounds = np.asarray(box, float)
        require(bounds.shape == (2, 3) and np.isfinite(bounds).all(), "grip box")
        self.bounds, self.R, self.O = bounds, R, O
        y = x @ R.T + O
        fixed = ((y >= bounds[0] - 1e-8) & (y <= bounds[1] + 1e-8)).all(axis=1)
        require(
            fixed.sum() >= 3
            and not fixed.all()
            and np.linalg.matrix_rank(x[fixed] - x[fixed].mean(axis=0)) >= 2,
            "underconstrained core",
        )
        self.free = np.repeat(~fixed, 3)
        self.solve = factorized(self.K[self.free][:, self.free].tocsc())
        self.u = np.zeros_like(x)
        self.tri = np.searchsorted(
            tags,
            np.concatenate(
                [m.mesh.getElementsByType(2, t)[1] for t in surfaces(m, solid)]
            ),
        ).reshape(-1, 3)
        self.p = x[self.tri]
        centers = self.p.mean(axis=1)
        self.tree = cKDTree(centers)
        self.radius = np.linalg.norm(self.p - centers[:, None], axis=2).max()

    def interpolate(self, points, displacement=None, band=0):
        if displacement is not None:
            facets = (self.x + displacement)[self.tri]
            centers = facets.mean(axis=1)
            tree = cKDTree(centers)
            radius = np.linalg.norm(facets - centers[:, None], axis=2).max()
        else:
            facets, tree, radius = self.p, self.tree, self.radius
        # Orthogonal projection and three edge projections on nearby facets.
        n = len(points)
        # A triangle cannot beat the nearest centroid if its entire
        # enclosing ball is farther away. Include every possible minimizer.
        distances = tree.query(points)[0]
        counts = tree.query_ball_point(
            points, distances + radius + band + 1e-10, return_length=True
        )
        count = max(2, int(counts.max()))
        require(count * n <= 300000, "projection budget")
        ids = tree.query(points, k=count)[1]
        p = facets[ids]
        a, b, c = p[:, :, 0], p[:, :, 1], p[:, :, 2]
        d = points[:, None] - a
        e, f = b - a, c - a

        def dot(x, y):
            return (x * y).sum(axis=-1)

        ee, ff, ef = dot(e, e), dot(f, f), dot(e, f)
        det = ee * ff - ef * ef
        require(det.min() > 0, "collapsed core facet")
        u = (ff * dot(d, e) - ef * dot(d, f)) / det
        v = (ee * dot(d, f) - ef * dot(d, e)) / det
        weights = [np.stack([1 - u - v, u, v], axis=-1)]
        for j in range(3):
            x = p[:, :, j]
            t = p[:, :, (j + 1) % 3] - x
            s = np.clip(dot(points[:, None] - x, t) / dot(t, t), 0, 1)
            weights.append(np.roll(np.stack([1 - s, s, s * 0], axis=-1), j, axis=-1))
        w = np.stack(weights, axis=2)
        err = np.linalg.norm(
            np.einsum("nkti,nkij->nktj", w, p) - points[:, None, None], axis=-1
        )
        err[w.min(axis=-1) < 0] = np.inf
        k, t = np.divmod(err.reshape(n, -1).argmin(axis=1), 4)
        i = np.arange(n)
        self.closest = ids[i, k]
        if band:
            # Compact partition of unity for near-ties. Use the same
            # interpolation for displacements and transpose load transfer.
            d = err.min(axis=2)
            scale = np.maximum(0, 1 - (d - d.min(axis=1, keepdims=True)) / band) ** 2
            scale /= scale.sum(axis=1, keepdims=True)
            row, col = np.nonzero(scale)
            choice = err[row, col].argmin(axis=1)
            coeff = w[row, col, choice] * scale[row, col, None]
            B = csr_matrix(
                (coeff.ravel(), (np.repeat(row, 3), self.tri[ids[row, col]].ravel())),
                shape=(n, len(self.u)),
            )
            return B, float(err[i, k, t].max())
        return csr_matrix(
            (w[i, k, t].ravel(), (np.repeat(i, 3), self.tri[ids[i, k]].ravel())),
            shape=(n, len(self.u)),
        ), float(err[i, k, t].max())

    def nonlinear(self, u):
        # Total Lagrangian St Venant-Kirchhoff in the rotating material frame.
        if not hasattr(self, "grad"):
            p = self.x[self.cells]
            J = p[:, 1:] - p[:, :1]
            self.vol = np.linalg.det(J) / 6
            g = np.linalg.inv(J).transpose(0, 2, 1)
            self.grad = np.concatenate([-g.sum(axis=1, keepdims=True), g], axis=1)
        F = np.eye(3) + u[self.cells].transpose(0, 2, 1) @ self.grad
        require(np.min(np.linalg.det(F)) > 0, "inverted elastic core")
        self.minJacobian = float(np.min(np.linalg.det(F)))
        strain = (F.transpose(0, 2, 1) @ F - np.eye(3)) / 2
        self.peakStrain = float(np.max(np.linalg.norm(strain, axis=(1, 2))))
        E, nu = self.mat["youngsModulus"], self.mat["poissonsRatio"]
        S = (
            E
            / (1 + nu)
            * (
                strain
                + np.eye(3)
                * (nu / (1 - 2 * nu) * np.trace(strain, axis1=1, axis2=2))[
                    :, None, None
                ]
            )
        )
        local = (self.grad @ (F @ S).transpose(0, 2, 1)) * self.vol[:, None, None]
        internal = np.zeros_like(u)
        np.add.at(internal, self.cells.ravel(), local.reshape(-1, 3))
        return internal.ravel(), float(self.vol @ ((S * strain).sum(axis=(1, 2))) / 2)

    def equilibrium(self, B, force, current=None):
        rhs = (B.T @ force).ravel()
        if current is not None:
            internal, energy = self.nonlinear(current)
            residual = internal - rhs
            trial = current.ravel().copy()
            trial[self.free] -= self.solve(residual[self.free])
            self.residual = np.linalg.norm(residual[self.free]) / max(
                1.0, np.linalg.norm(rhs)
            )
            return trial.reshape(-1, 3), energy, residual.reshape(-1, 3).sum(axis=0)
        u = np.zeros_like(rhs)
        u[self.free] = self.solve(rhs[self.free])
        residual = self.K @ u - rhs
        require(
            np.linalg.norm(residual[self.free]) < 1e-7 * max(1, np.linalg.norm(rhs)),
            "core residual",
        )
        return u.reshape(-1, 3), float(rhs @ u / 2), residual.reshape(-1, 3).sum(axis=0)


class Elastic:
    def __init__(self, m, solids, body, R, O, cfg, request):
        self.adaptive = bool(cfg.get("adaptiveCoupling"))
        self.band = float(cfg.get("projectionBandMm", 0))
        require(
            0 <= self.band <= float(cfg["sizeMm"]) * 0.02
            and (not self.band or self.adaptive),
            "projection band",
        )
        require(
            not self.adaptive or cfg.get("finiteStrain"),
            "adaptive coupling requires finite strain",
        )
        self.limit = float(cfg["maxElasticMm"])
        h = float(cfg["sizeMm"])
        require(
            0 < self.limit < h / (2 if self.adaptive else 4),
            "core size",
        )
        for k in ("Mesh.MeshSizeMin", "Mesh.MeshSizeMax"):
            gmsh.option.setNumber(k, h)
        self.report_gap = cfg.get("reportGap", False)
        self.updated = bool(cfg.get("finiteStrain"))
        require(
            not self.updated or not cfg.get("release"),
            "finite strain release unavailable",
        )
        self.master = {}
        self.fitted = bool(cfg.get("fitGrips"))
        cores = solids
        if self.fitted:
            from scipy.spatial.transform import Rotation

            cores = []
            for solid, box in zip(solids, cfg["gripsMm"], strict=True):
                lo, hi = np.array(box, float)
                require(np.all(hi > lo), "grip volume")
                tool = [(3, m.occ.addBox(*(lo - O), *(hi - lo)))]
                angle = Rotation.from_matrix(R.T).as_rotvec()
                if np.linalg.norm(angle) > 1e-12:
                    m.occ.rotate(tool, 0, 0, 0, *angle, np.linalg.norm(angle))
                cut, _ = m.occ.cut(m.occ.copy([solid]), tool)
                require(len(cut) == 1 and cut[0][0] == 3, "disconnected grip cut")
                cores.extend(cut)
            m.occ.synchronize()
            m.setVisibility(m.getEntities(), 0)
            m.setVisibility(cores, 1, recursive=True)
        # Count the actual meshed volumes after removing prescribed grips.
        require(
            sum(m.occ.getMass(*s) for s in cores) / h**3
            < (6200 if self.fitted else 4500),
            "core size",
        )
        gmsh.option.setNumber("Mesh.MeshOnlyVisible", int(self.fitted))
        try:
            m.mesh.generate(3)
        finally:
            gmsh.option.setNumber("Mesh.MeshOnlyVisible", 0)
        tags, xyz, _ = m.mesh.getNodes()
        coords = dict(zip(tags, xyz.reshape(-1, 3)))
        self.materials = [
            request["material"],
            request["joint"].get("material", request["material"]),
        ]
        self.a, self.b = [
            Core(m, cores[i], self.materials[i], cfg["gripsMm"][i], R, O, coords)
            for i in [body, 1 - body]
        ]
        m.mesh.clear()
        if self.fitted:
            m.occ.remove(cores, recursive=True)
            m.occ.synchronize()
            m.setVisibility(m.getEntities(), 1)
        self.old = {}
        self.previous = None
        self.work = 0.0
        self.pending = None
        self.release = cfg.get("release")

    def advance(self, L, pose, rot, x, arms, candidates):
        idx = []
        gaps = []
        normals = []
        targets = []
        for i in candidates:
            tag = L.m.occ.addPoint(*x[i])
            try:
                d, p, q = closest(L.m, (0, tag), L.fixed)
            finally:
                L.m.occ.remove([(0, tag)])
            if d > L.depth + 2 * self.limit:
                continue
            require(
                d > 1e-7 and abs(np.linalg.norm(p - q) - d) < 1e-6 * d,
                "core projection",
            )
            idx.append(i)
            gaps.append(d)
            normals.append((p - q) / np.linalg.norm(p - q))
            targets.append(q)
        delta = pose - self.previous if self.previous is not None else pose * 0
        self.previous = pose
        detached = not idx or min(gaps) >= L.depth
        if detached and self.pending is not None and self.release:
            require(
                self.a.mass is not None and self.b.mass is not None, "density required"
            )
            from layer_release import transient

            motion = transient(self.a, self.b, *self.pending, L.kn, L.kt, self.release)
        else:
            motion = None
        self.pending = None
        if detached:
            self.master = {}
            self.old = {}
            self.a.u.fill(0)
            self.b.u.fill(0)
            return dict(
                releaseMotion=motion,
                sites=[],
                forceN=[0] * 3,
                momentNmm=[0] * 3,
                storedNmm=0,
                bulkNmm=0,
                frictionNmm=self.work,
                safety=None,
            )
        n = np.array(normals)
        if self.fitted:
            for core, points in ((self.a, L.x[idx]), (self.b, np.asarray(targets))):
                lo, hi = core.bounds
                local = points @ core.R.T + core.O
                require(
                    not ((local >= lo - 1e-8) & (local <= hi + 1e-8)).all(axis=1).any(),
                    "contact overlaps fitted grip",
                )
        A, ea = self.a.interpolate(L.x[idx])
        B, eb = self.b.interpolate(np.array(targets))

        def transport(n):
            base = np.zeros_like(n)
            active = np.zeros(len(idx), dtype=bool)
            for j, i in enumerate(idx):
                if i not in self.old:
                    continue
                active[j] = True
                old, e, arm = self.old[i]
                v = np.cross(old, n[j])
                require(old @ n[j] > 0, "normal jump")
                base[j] = (
                    e + np.cross(v, e) + np.cross(v, np.cross(v, e)) / (1 + old @ n[j])
                )
                base[j] += L.R.T @ delta[:3] + np.cross(
                    L.axis * np.deg2rad(delta[3]), (arm + arms[i]) / 2
                )
            return base, active

        base, active = transport(n)
        changed = set()
        if self.updated:
            reference, _ = self.b.interpolate(x[idx], band=self.band)
            original = np.linalg.norm(x[idx] - reference @ self.b.x, axis=1)
            first = self.b.closest.copy()
        u, v = self.a.u, self.b.u
        omega = 0.5 if self.adaptive else 0.75
        prior = None
        for iteration in range(180 if self.adaptive else 60):
            if self.updated:
                current = x[idx] + rot.apply(A @ u)
                B, _ = self.b.interpolate(current, v, self.band)
                separation = current - B @ (self.b.x + v)
                lengths = np.linalg.norm(separation, axis=1)
                require(lengths.min() > 1e-9, "ambiguous core normal")
                n = separation / lengths[:, None]
                require(
                    np.min((n * np.asarray(normals)).sum(axis=1)) > 0, "core crossing"
                )
                dist = np.asarray(gaps) + lengths - original
                base, active = transport(n)
                changed.update(np.flatnonzero(first != self.b.closest).tolist())
            else:
                relative = rot.apply(A @ u) - B @ v
                dist = gaps + (relative * n).sum(axis=1)
            require(dist.min() > 0, "core penetration")
            pressure = L.kn * np.maximum(0, L.depth - dist)
            trial = base + active[:, None] * (
                rot.apply(A @ (u - self.a.u)) - B @ (v - self.b.u)
            )
            trial -= n * (n * trial).sum(axis=1)[:, None]
            length = np.linalg.norm(trial, axis=1)
            cap = L.mu * pressure / L.kt
            elastic = trial * np.minimum(1, cap / np.maximum(1e-30, length))[:, None]
            f = L.w[idx, None] * (pressure[:, None] * n - L.kt * elastic)
            a, U, ra = self.a.equilibrium(
                A, rot.inv().apply(f), u if self.updated else None
            )
            b, V, rb = self.b.equilibrium(B, -f, v if self.updated else None)
            error = max(np.max(abs(a - u)), np.max(abs(b - v)))
            if error < 1e-10 and (
                not self.updated or max(self.a.residual, self.b.residual) < 1e-7
            ):
                break
            if self.adaptive:
                # Vector Aitken relaxation on both bodies, with bounded damping.
                correction = np.r_[(a - u).ravel(), (b - v).ravel()]
                if prior is not None:
                    delta_r = correction - prior
                    denom = delta_r @ delta_r
                    if denom > 1e-28:
                        omega = float(
                            np.clip(-omega * (prior @ delta_r) / denom, 0.05, 1.0)
                        )
                prior = correction
            u, v = (1 - omega) * u + omega * a, (1 - omega) * v + omega * b
        else:
            raise ValueError("core coupling did not converge")
        peak = max(np.linalg.norm(z, axis=1).max() for z in [a, b])
        require(peak <= self.limit, "core displacement exceeds search margin")
        self.a.u, self.b.u = a, b
        self.old = {
            i: (n[j], elastic[j], arms[i]) for j, i in enumerate(idx) if pressure[j] > 0
        }
        self.work += float(L.w[idx] @ (L.mu * pressure * np.maximum(0, length - cap)))
        stored = L.w[idx] @ (pressure**2 / L.kn + L.kt * (elastic**2).sum(axis=1)) / 2
        if self.release and self.old:
            mask = pressure > 0
            self.pending = (
                A[mask],
                L.w[idx][mask],
                rot.inv().apply(n[mask]),
                rot.inv().apply((pressure[:, None] * n / L.kn - elastic)[mask]),
            )
        points = (x[idx] + rot.apply(A @ a)) @ L.R.T + L.O
        switches = 0
        if self.updated:
            master = {
                i: int(self.b.closest[j]) for j, i in enumerate(idx) if pressure[j] > 0
            }
            switches = sum(
                master[i] != self.master[i] for i in master.keys() & self.master.keys()
            )
            self.master = master
        sites = [
            dict(
                id=int(i),
                facet=self.master.get(i),
                pointMm=points[j].tolist(),
                areaMm2=L.w[i],
                pressureMPa=pressure[j],
                shearMPa=L.kt * np.linalg.norm(elastic[j]),
                slip=bool(length[j] > cap[j]),
            )
            for j, i in enumerate(idx)
            if pressure[j] > 0
        ]
        from contact_patch import integrate

        return dict(
            deformedPatch=(
                integrate(L.triangles, len(L.x), idx, points, L.kn * (L.depth - dist))
                if self.report_gap
                else None
            ),
            sites=sites,
            gapSamples=(
                np.column_stack([points, dist - L.depth]).tolist()
                if self.report_gap
                else None
            ),
            finiteStrain=self.updated,
            projectionBandMm=self.band,
            minimumJacobian=(
                min(self.a.minJacobian, self.b.minJacobian) if self.updated else None
            ),
            peakGreenStrainNorm=(
                max(self.a.peakStrain, self.b.peakStrain) if self.updated else None
            ),
            facetSwitches=switches,
            remappedSites=sum(1 for j in changed if pressure[j] > 0),
            forceResidual=(
                max(self.a.residual, self.b.residual) if self.updated else None
            ),
            forceN=(L.R @ f.sum(axis=0)).tolist(),
            momentNmm=(L.R @ np.cross(arms[idx], f).sum(axis=0)).tolist(),
            reactionsN=[(L.R @ rot.apply(ra)).tolist(), (L.R @ rb).tolist()],
            storedNmm=stored,
            bulkNmm=U + V,
            frictionNmm=self.work,
            maxElasticMm=peak,
            iterations=iteration + 1,
            residualMm=error,
            projectionMm=max(ea, eb),
            safety=None,
        )
