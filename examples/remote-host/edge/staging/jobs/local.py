"""Run only from tests. Each invocation has a fresh child-usage counter."""
from supervise import supervise, MIB
import sys
import json

print(json.dumps(supervise(sys.stdin.buffer.read(MIB + 1), sys.argv[1], sys.argv[2])))
