"""Open the CSV files of external-csv.ts with Python's csv module and LibreOffice Calc."""

import csv
import io
import re
import subprocess
import sys
from pathlib import Path

directory = Path(sys.argv[1])
names = ["participants", "responses", "aggregate", "actions"]
paths = [directory / f"{name}.csv" for name in names]
guarded = 0

for path in paths:
    raw = path.read_bytes()
    assert raw.startswith(b"\xef\xbb\xbf"), f"{path.name}: no BOM"
    text = raw.decode("utf-8-sig")
    outside_quotes = re.sub(r'"[^"]*"', "", text)
    assert not re.search(r"(?<!\r)\n", outside_quotes), f"{path.name}: a row without CRLF"
    rows = list(csv.reader(io.StringIO(text, newline=""), strict=True))
    fields = [field for row in rows for field in row]
    exposed = [f for f in fields if re.match(r"\s*[=+@]|\s*-\D", f)]
    assert not exposed, f"{path.name}: not guarded: {exposed}"
    guarded += sum(bool(re.match(r"'\s*[=+@-]", f)) for f in fields)
    print(f"python csv  {path.name}: {len(rows)} rows, {max(map(len, rows))} columns")
assert guarded == 6, f"{guarded} guarded texts instead of 6"

# Comma, double quote, UTF-8, from line 1.
subprocess.run(
    ["soffice", "--headless", "--convert-to", "fods", "--infilter=CSV:44,34,76,1"]
    + ["--outdir", str(directory), *map(str, paths)],
    check=True,
    capture_output=True,
    timeout=100,
)
for path in paths:
    sheet = path.with_suffix(".fods").read_text(encoding="utf8")
    formulas = sheet.count("table:formula")
    assert formulas == 0, f"{path.name}: {formulas} formulas"
    print(f"LibreOffice {path.name}: 0 formulas")
