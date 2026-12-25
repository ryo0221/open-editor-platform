"""Supply three or more STEP AT2 reports coarse to fine."""

import json, sys
from pathlib import Path
from bulk_report import force_convergence

if __name__ == "__main__":
    result = force_convergence([json.loads(Path(f).read_text()) for f in sys.argv[1:]])
    print(json.dumps(result, allow_nan=False))
    sys.exit(0 if result["lastTwoWithinTwoPercent"] else 1)
