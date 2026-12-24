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

Install Python 3 with CadQuery 2.7.0, NumPy and SciPy on the compute host.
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
