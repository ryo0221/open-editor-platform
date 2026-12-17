"""One invocation per fresh container. No HTTP listener or Host credentials."""
import ctypes
import errno
import json
import os
import resource
import signal
import subprocess
import sys
import tempfile
import time

MIB = 1024 * 1024
# Selected by the Host, never by the untrusted input stream.
with open(os.path.join(os.path.dirname(__file__), "profiles.json"), encoding="ascii") as file:
    profile = json.load(file)[sys.argv[-1] if sys.argv[-1] in ("light","heavy") else "light"]
WALL = profile["wallMs"] / 1000
CPU = profile["cpuSeconds"]
MEMORY_KIB = profile["instance"]["memoryMib"] * 1024
SCALE = MEMORY_KIB // (512 * 1024)
IO_LIMIT = profile["ioMiB"] * MIB


def guard(child, data, start):
    # The platform enforces the whole instance limit. Kill the job early
    # if the supervisor + node reach the cap. Never count virtual addresses as RSS.
    while True:
        remaining = WALL - (time.monotonic_ns() - start) / 1e9
        if remaining <= 0:
            return "resource-limit:time"
        try:
            child.communicate(data, timeout=min(0.02, remaining))
            return None
        except subprocess.TimeoutExpired:
            # communicate retains its input and offset after a timeout.
            data = None
        try:
            with open(f"/proc/{child.pid}/status", encoding="ascii") as status:
                rss = next((int(line.split()[1]) for line in status
                            if line.startswith("VmRSS:")), None)
        except (FileNotFoundError, ProcessLookupError):
            rss = None
        if rss is None:
            # Linux can drop the address space before publishing the exit code.
            # Require wait() to confirm that case and obtain the final high water mark.
            try:
                child.wait(timeout=0.05)
            except subprocess.TimeoutExpired as exc:
                raise RuntimeError("missing-memory-measurement") from exc
            return None
        if rss + resource.getrusage(resource.RUSAGE_SELF).ru_maxrss > MEMORY_KIB:
            return "resource-limit:memory"


def restrict(cad=False):
    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    resource.setrlimit(resource.RLIMIT_CPU, (CPU, CPU + 1))
    resource.setrlimit(resource.RLIMIT_FSIZE, (IO_LIMIT + 1, IO_LIMIT + 1))
    # V8 reserves virtual space at startup. Bound committed data separately.
    resource.setrlimit(resource.RLIMIT_AS, (768 * MIB * SCALE, 768 * MIB * SCALE))
    # V8 counts its reserved Wasm code pages towards RLIMIT_DATA. Keep
    # the shape process below the heavy RSS cap even with this reservation.
    data_limit = (896 if cad else 320 * SCALE) * MIB
    resource.setrlimit(resource.RLIMIT_DATA, (data_limit, data_limit))
    lib = ctypes.CDLL("libseccomp.so.2")
    lib.seccomp_init.restype = ctypes.c_void_p
    ctx = ctypes.c_void_p(lib.seccomp_init(0x7FFF0000))  # SCMP_ACT_ALLOW
    if not ctx:
        raise RuntimeError("isolation-failed")
    for name in (b"socket", b"connect", b"socketpair", b"io_uring_setup"):
        number = lib.seccomp_syscall_resolve_name(name)
        if number < 0 or lib.seccomp_rule_add(ctx, 0x50000 | errno.EPERM, number, 0):
            raise RuntimeError("isolation-failed")
    if lib.seccomp_load(ctx):
        raise RuntimeError("isolation-failed")
    lib.seccomp_release(ctx)


def supervise(data, entry="/job/worker.mjs", node="/usr/local/bin/node", *, cad_dir=None):
    if not data or len(data) > IO_LIMIT:
        raise ValueError("invalid-input")
    start = time.monotonic_ns()
    error = None
    result = None
    with tempfile.TemporaryFile() as out, tempfile.TemporaryFile() as err:
        command = [node, "--v8-pool-size=1", "--no-addons",
                   f"--max-old-space-size={160 * SCALE}"]
        if cad_dir is None:
            command.extend(["--jitless", entry])
        else:
            # A separate Host-selected evaluator needs WebAssembly. Keep the same
            # CPU, RSS, address space, I/O and seccomp limits as the model job.
            command.extend(["--disallow-code-generation-from-strings",
                            "--disable-wasm-trap-handler", "--wasm-max-mem-pages=3072",
                            "--wasm-num-compilation-tasks=1", "--no-wasm-tier-up",
                            "--no-wasm-async-compilation",
                            "--wasm-max-code-space-size-mb=64",
                            "--wasm-max-initial-code-space-reservation=32",
                            "--permission", "--allow-fs-read=" + cad_dir, entry, cad_dir])
        child = subprocess.Popen(
            command,
            env={"MALLOC_ARENA_MAX": "1", "UV_THREADPOOL_SIZE": "1", "TZ": "UTC"},
            preexec_fn=lambda: restrict(cad_dir is not None),
            stdin=subprocess.PIPE, stdout=out, stderr=err,
            start_new_session=True, close_fds=True)
        try:
            error = guard(child, data, start)
        finally:
            if child.poll() is None:
                os.killpg(child.pid, signal.SIGKILL)
                child.wait()
        elapsed = (time.monotonic_ns() - start + 999999) // 1000000
        usage = resource.getrusage(resource.RUSAGE_CHILDREN)
        cpu = round((usage.ru_utime + usage.ru_stime) * 1000000)
        output_bytes = os.fstat(out.fileno()).st_size
        err.seek(0)
        diagnostic = err.read(8192).lower()
        if elapsed > WALL * 1000:
            error = "resource-limit:time"
        elif child.returncode == -signal.SIGXCPU or cpu > CPU * 1000000:
            error = "resource-limit:cpu"
        elif usage.ru_maxrss > MEMORY_KIB or any(
                s in diagnostic for s in (b"out of memory", b"bad_alloc", b"allocation failed")):
            error = "resource-limit:memory"
        elif child.returncode == -signal.SIGXFSZ or output_bytes > IO_LIMIT or b"efbig" in diagnostic:
            error = "resource-limit:output"
        elif child.returncode:
            error = error or "worker-failed"
        elif not error:
            out.seek(0)
            try:
                result = json.load(out)
                if not isinstance(result, dict):
                    raise ValueError()
                error = result.get("error")
            except (ValueError, RecursionError):
                error = "worker-failed"
        return {"cpuUs": cpu, "peakKiB": usage.ru_maxrss, "processingMs": elapsed,
                "outputBytes": output_bytes, "error": error, "data": None if error else result}


if __name__ == "__main__":
    print(json.dumps(supervise(sys.stdin.buffer.read(IO_LIMIT + 1)), ensure_ascii=False,
                     separators=(",", ":")))
