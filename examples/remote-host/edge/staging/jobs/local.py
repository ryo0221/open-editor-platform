"""Run only from tests. Each invocation has a fresh child-usage counter."""
from supervise import supervise, IO_LIMIT
import sys
import json

cad_dir = sys.argv[3] if len(sys.argv) == 5 and sys.argv[4] == "heavy" else None
print(json.dumps(supervise(sys.stdin.buffer.read(IO_LIMIT + 1), sys.argv[1], sys.argv[2],
                           cad_dir=cad_dir)))
