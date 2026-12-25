# fem-mesher build

`build.sh <out-dir>` builds `fem-mesher.mjs` and `fem-mesher.wasm`, an Emscripten module with Netgen's volume mesher and the thin wrapper `fem_mesher.cpp`. Its inputs are pinned in `build.mjs`: the Netgen and zlib commits and the emsdk image digest. The script checks out the sources with git on the host (or uses `NETGEN_SRC` / `ZLIB_SRC` at the pinned commits) and then compiles inside the image. The container needs no network.

```sh
IMAGE_PREFIX=mirror.gcr.io/ sh scripts/fem-mesher/build.sh work/fem-mesher
```

- **Reproducible:** two builds on 2026-11-05 gave the same `wasmSha256` and `jsSha256` as `build.mjs`. The package test checks a dist against those hashes.
- **Built without:** Netgen's GUI, Python, OCC, MPI and threads. Only the volume mesher is linked (about 2.4 MB of Wasm). zlib is compiled from source because the emsdk port download is not reachable everywhere.
- **Licence:** Netgen is LGPL-2.1. `NOTICE.txt` travels with the Wasm and names the corresponding source: the unmodified tagged Netgen release, this wrapper and this script, so anyone can relink against a modified Netgen. zlib is under the zlib licence.
- **Distribution:** not released yet. The dist sits in the project's shared files (`kernels/fem-mesher-4cad8e8476e3`). A public release, like the CAD kernel's, waits for the owner's approval.
- **Development use:** the Playground dev server serves a dist named by `FEM_MESHER_DIST` at `/fem-mesher/` after checking both hashes (`scripts/dev/fem-mesher.mjs`); a static build carries none.

## Private production service

Install Python 3 with CadQuery 2.7.0, NumPy, SciPy, SymPy 1.14.0 and z3-solver 4.14.1.0 on the compute host.
Run from the repository root with a verified mesher distribution.

```sh
SIMP_ROUND_ORIGIN=https://cad.example.org FEM_MESHER_SERVICE=1 \
  FEM_MESHER_DIST="$PWD/work/fem-mesher" node scripts/fem-mesher/round-service.mjs
```

Serve the built editor with its full CAD kernel. Route `/__simp-round` and
`/fem-mesher/` through an authenticated reverse proxy to 127.0.0.1 on
`SIMP_ROUND_PORT` (default 4198). Preserve Origin, restrict access to trusted
users and rate-limit requests. Origin checking alone provides no authentication.
Allow 90 seconds for the geometry process. Keep the service private pending
distribution approval. For local Vite preview set `SIMP_ROUND_HOST=1` and
`FEM_MESHER_SERVICE=1` with the same dist and omit SIMP_ROUND_ORIGIN.

### Independent curved end-traction service

The optional same-origin POST endpoint `/__graded-solve` accepts only a registered
STEP digest and an index from 0 through 5. The server selects the STEP pair,
mesh size, supports, traction and material. Each request runs a new NGSolve
solve in a temporary directory. No displacement or response cache is used.
The trusted cases directory contains the three STEP pairs and their fillet
metadata from the verification bundle. Keep it read-only to clients.

Use Python 3.12 with gmsh 4.15.1, ngsolve and netgen-mesher 6.2.2608,
numpy 2.3.5 and scipy 1.17.0. Set these variables before starting Vite
or the private round-service.mjs process documented above.

```sh
export CAD_GRADED_CASES=/absolute/path/to/cases
export CAD_GRADED_PYTHON=/absolute/path/to/venv/bin/python
# Optional. Omit both lines below to mesh from STEP on every solve.
export CAD_GRADED_MESHES=/absolute/path/to/independent-meshes
"$CAD_GRADED_PYTHON" scripts/fem-mesher/graded-live.py --prepare
```

Use a dedicated directory for these meshes. Each STEP is meshed from scratch
by Gmsh. The older paired transport study uses a different discretization.
A missing mesh or mismatch in either digest fails closed when the cache is
configured. Geometry and quality are checked again before assembly.
Keep the service on loopback behind an authenticated same-origin proxy in
production. Allow for up to 600 seconds per level and do not cache responses.

### Editor STEP study

Set `FEM_STEP_SERVICE=1` for the Vite dev or preview host and point
`CAD_GRADED_PYTHON` at Python with Gmsh 4.15.1, NGSolve 6.2.2608 and NumPy.
Use a trusted loopback environment with resource isolation and trusted STEP files.
This opt-in service accepts uploaded geometry and runs native parsers.
It is unsuitable for public or untrusted traffic. The editor sends one JSON POST
to `/__step-study` per level only on explicit submission. The request includes
the full STEP, SHA-256, material, loads, supports, solver limits and mesh sizes.
No fixture directory or cached mesh is required. Each call uses a temporary
directory. Limits include 12 MB JSON, two concurrent jobs, 600 seconds per
job and 80,000 tetrahedra before elevation. Only unscaled single
solids (including rigid placements in mm) with fixed faces and face forces, pressures or gravity are supported.
Gmsh uses its own grading. Local controls and defeaturing are rejected.

### Paired and independently meshed controls

The paired sensitivity test fixes all nodes of selected faces in addition
to the STEP-local X ends. The last row uses a shear field, and the other
rows use contraction. Match by both limit and shear flag. Nonincident triangles on the same or different
shells must pass the swept separation check. Shared vertices use a separating plane and shared edges use
projected derivative bounds. Indeterminate separation blocks the trial. The placed study transforms the face
signature to local coordinates, solves in that frame, and reports world
positions, resultant forces and moments about the world origin.

Run the following from the repository root. Use the CadQuery environment
for shape generation and the solver interpreter for native STEP analysis.
The control requires the matching round-simp.py bar.npy, bar.step, cad.json
and the 620 N editor export, with an unused output directory.

```sh
python3 scripts/fem-mesher/compare-cad.py "$BAR_DIR" "$EDITOR_JSON" "$OUT" "$CAD_GRADED_PYTHON"
python3 scripts/fem-mesher/report-cad.py "$OUT" "$EDITOR_JSON"
"$CAD_GRADED_PYTHON" scripts/fem-mesher/test_step_pose.py
"$CAD_GRADED_PYTHON" scripts/fem-mesher/test_step_boundary.py
"$CAD_GRADED_PYTHON" scripts/fem-mesher/test_shell_clearance.py
```

Append `--confirm-shear` to compare-cad.py to refine the reference and
shear trials twice more. Set `CAD_POSE_DIR` for test_step_pose.py and
Playwright to share the generated side.step control.

The CAD control offsets spline poles. The paired editor test moves quadratic
mesh nodes. The two displacement fields approximate the same smooth profile
at different points. Their difference includes that modeling difference.
The surface audit samples each face during meshing of the control itself.
Distances are in mm. The reverse sample uses a corresponding element point,
so its distance bounds the sampled CAD point's minimum distance from above.
Neither direction is a continuous Hausdorff certificate.
