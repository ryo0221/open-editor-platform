"""Collect paired Playwright results. Native benchmark factors belong to their own load case."""

from pathlib import Path
import json, sys, shutil, math

root = Path(sys.argv[1])
native = json.loads((root / "report.json").read_text())["cases"]
distance = json.loads((root / "distance.json").read_text())
cases = {
    "multi0": "中空直方体",
    "multi1": "L字",
    "double0": "内殻2つ",
    "cross0": "ポケット",
}
names = {
    "affine": "平面近似の四面体",
    "curved": "曲面四面体",
    "manufactured": "既知解による検算（内壁にも荷重）",
}
page = """<!doctype html><html lang=ja><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1"><title>隅Rと応力の検証</title>
<style>body{margin:1rem auto;max-width:58rem;padding:0 1rem;font:16px/1.65 system-ui;color:#172e42}article{border-top:3px solid #157579;margin-top:2rem}a{color:#00666c}table{border-collapse:collapse;font-size:clamp(12px,2vw,16px);width:100%;font-variant-numeric:tabular-nums}td,th{text-align:right;border-bottom:1px solid #bcd;padding:.25rem}img{width:100%;height:auto}h1{font-size:1.5rem}h3{font-size:1.05rem}small{color:#43536a}section{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,340px),1fr));gap:1rem}</style>
<h1>最小隅Rと応力の検証</h1>
<p>R1.00 mm と R1.01 mm の等体積候補を比較。500 N、210 GPa、ポアソン比0。エディタの2段階の検証量は変位。下表の応力は各最終段の標本最大値（MPa）。</p>
<p>独立解析は両形状の要素品質と収束、境界差2%以内を確認。降伏と脆性引張の安全率はそれぞれ仮想強度250 MPa、20°C、要求安全率2。既知解は別の荷重条件であり、実部品の強度保証には使用できません。</p>
<a href=report.json>独立解析 JSON</a> · <a href=distance.json>境界標本 JSON</a> · <a href=editor.json>エディタ集計 JSON</a>"""
summary = {}
for part, title in cases.items():
    d = distance[part]
    peak = max(d[k]["maximumMm"] for k in ["forward", "reverse"])
    page += f"<article><h2>{title}</h2>双方向の境界移動の標本最大値 {peak:.6f} mm<table><tr><th>R</th><th>変位 mm</th><th>ミーゼス</th><th>最大主</th><th>反力 N</th></tr>"
    for idx, suffix in enumerate(["", "-offset"]):
        tag = part + suffix
        results = []
        for device in ["desktop", "mobile"]:
            (src,) = Path(sys.argv[2 + idx]).glob("*-reanalysis-" + tag + "-" + device)
            dest = root / tag / device
            dest.mkdir(parents=True, exist_ok=True)
            for file in [
                "analysis.json",
                "von-mises.png",
                "displacement.png",
                "reanalysis.png",
            ]:
                shutil.copy(src / file, dest / file)
            record = json.loads((dest / "analysis.json").read_text())
            if record["status"] != "verified" or len(record["levels"]) != 2:
                raise ValueError(tag)
            results.append(record["levels"])
        if results[0] != results[1]:
            raise ValueError(tag + " inconsistent displays")
        rows = []
        for level in results[0]:
            m = level["metrics"]
            if not abs(m["reaction-force"] - 500) < 1e-3:
                raise ValueError(tag + " equilibrium")
            rows.append(
                dict(
                    nodes=level["nodes"],
                    elements=level["elements"],
                    vm=m["max-von-mises"],
                    principal=level["trace"][4],
                    displacement=m["max-displacement"],
                    reaction=m["reaction-force"],
                )
            )
        a, b = rows
        summary[tag] = dict(
            levels=rows,
            change={
                k: abs(a[k] - b[k]) / max(a[k], b[k])
                for k in ["vm", "principal", "displacement"]
            },
        )
        page += f'<tr><td>{1+idx*.01:.2f}</td><td>{b["displacement"]:.4g}</td><td>{b["vm"]:.4f}</td><td>{b["principal"]:.4f}</td><td>{b["reaction"]:.3f}</td></tr>'
    page += "</table>"
    for case in native:
        if case["part"] != part:
            continue
        page += f'<h3>{names[case["method"]]}</h3>'
        if case["accepted"]:
            err = case["relativeError"]
            page += f'応力の境界差 {abs(err["vm"]):.5%} ／ {abs(err["principal"]):.5%}'
            for i, r in enumerate(case["pairedRuns"]):
                f = r["factors"]
                page += f'<br>R{1+.01*i:.2f} 降伏 {f["vm"]:.3f} ／ 脆性引張 {f["principal"]:.3f}'
        else:
            page += "安全率を保留。" + "、".join(
                {
                    "quality": "要素品質不足",
                    "inverted-element": "曲面要素反転",
                    "unconverged": "未収束",
                    "refinement-stalled": "細分化停滞",
                    "boundary-error": "境界差超過",
                }[v]
                for v in case["reasons"]
            )
    for i, suffix in enumerate(["", "-offset"]):
        page += f"<details><summary>R{1+.01*i:.2f} の画面・記録</summary><section>"
        for device in ["desktop", "mobile"]:
            link = f"{part+suffix}/{device}"
            page += f'<div><a href="{link}/analysis.json">{device} JSON</a>'
            for field in ["von-mises", "displacement"]:
                page += f'<a href="{link}/{field}.png"><img alt="{field}" loading=lazy src="{link}/{field}.png"></a>'
            page += "</div>"
        page += "</section></details>"
    page += "</article>"
(root / "editor.json").write_text(json.dumps(summary, indent=2, allow_nan=False))
(root / "index.html").write_text(page + "</html>")
