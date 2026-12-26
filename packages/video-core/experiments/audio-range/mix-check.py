"""Independent integer oracle for the two overlapping DC signals in mix.mjs."""
from pathlib import Path
import subprocess
import sys


def envelope(sample):
    return max(0, min(480, sample, 9600 - sample))


for name in ("A", "B", "master"):
    for bits in (16, 24):
        path = Path(sys.argv[1]) / f"{name}-{bits}.wav"
        meta = subprocess.check_output(["sox", "--i", str(path)], text=True)
        for option, expected in [("-r", 48000), ("-c", 2), ("-b", bits), ("-s", 12000)]:
            if int(subprocess.check_output(["sox", "--i", option, str(path)])) != expected:
                raise ValueError(meta)
        raw = subprocess.check_output(["sox", "-D", str(path), "-t", "raw", "-L", "-"])
        stride = bits // 8
        if len(raw) != 24000 * stride:
            raise ValueError(meta)
        for i in range(12000):
            a = envelope(i) if name != "B" else 0
            b = envelope(i - 2400) if name != "A" else 0
            for ch, value in enumerate((4 * a - b, -2 * b)):
                p = (2 * i + ch) * stride
                actual = int.from_bytes(raw[p:p + stride], "little", signed=True)
                denominator = 480 * 32
                expected = (abs(value) * (1 << (bits - 1)) + denominator // 2) // denominator
                if actual != (-expected if value < 0 else expected):
                    raise ValueError((path, i, ch, actual, expected))
        print(path.name, "PASS")
