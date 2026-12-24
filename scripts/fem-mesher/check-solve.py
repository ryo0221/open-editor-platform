import sys, numpy as np
from scipy.sparse import csr_matrix
from scipy.sparse.linalg import splu


def read(name, t=float):
    return np.fromfile(sys.argv[1] + "/" + name, dtype=t)


f = read("force")
A = csr_matrix(
    (read("values"), read("cols", "i4"), read("rowPtr", "i4")), shape=(len(f), len(f))
)
A.eliminate_zeros()
free = read("free", "u1").astype(bool)
u = np.zeros_like(f)
u[free] = splu(
    A[free][:, free].tocsc(), permc_spec="MMD_AT_PLUS_A", diag_pivot_thresh=0
).solve(f[free])
u.tofile(sys.argv[1] + "/u")
