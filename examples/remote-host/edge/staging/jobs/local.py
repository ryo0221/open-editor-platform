"""Run only from tests. Each invocation has a fresh child-usage counter."""
from supervise import supervise, IO_LIMIT
import sys
import json

print(json.dumps(supervise(sys.stdin.buffer.read(IO_LIMIT + 1), sys.argv[1], sys.argv[2])))
