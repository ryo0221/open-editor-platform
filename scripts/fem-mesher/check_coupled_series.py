"""Offline gate for the coaxial STEP benchmark, coarse to fine."""

import json
import sys
from pathlib import Path
from test_contact_field import coupled_series

if __name__ == "__main__":
    result = coupled_series([json.loads(Path(f).read_text()) for f in sys.argv[1:]])
    print(json.dumps(result, allow_nan=False))
    sys.exit(0 if result["lastTwoWithinTwoPercent"] else 1)
