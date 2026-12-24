/* global document, ResizeObserver, URL, Blob */
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
const { original, preview, report } = JSON.parse(document.querySelector('#input').textContent);
const style = document.createElement('style');
style.textContent = `
*{box-sizing:border-box}body{background:#eef3f6;color:#17334a;font:15px/1.65 system-ui,sans-serif;margin:0}main{max-width:1080px;margin:auto;padding:30px 20px}header,.flex,nav{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px}
small{color:#28606f;font-weight:650;letter-spacing:.1em}h1,h2,p{margin:5px 0 12px}h1{font-size:26px}h2{font-size:17px}article{padding:18px;background:white;border-radius:12px;border:1px solid #d7e2e8;margin-top:14px}button,a{font:inherit;font-weight:600;padding:7px 14px;background:#fff;border:1px solid #b6cdd6;border-radius:7px;color:#115a6a;text-decoration:none;cursor:pointer}button[aria-pressed=true]{color:white;background:#155b64;border-color:#155b64}nav{justify-content:flex-start}canvas{display:block;width:100%;height:clamp(215px,33vw,345px);touch-action:none}table{border-collapse:collapse;width:100%;font-variant-numeric:tabular-nums}th,td{text-align:right;padding:8px;border-bottom:1px solid #dce8ed}th{color:#476473;font-size:13px}td:first-child,th:first-child{text-align:left}strong{color:#006a5f}em{font-style:normal;color:#a34514}section{display:grid;grid-template-columns:1fr 1fr;gap:14px}.number{font-size:23px;font-weight:700}footer{padding:20px 0;color:#466471;font-size:13px}
@media(max-width:680px){main{padding:14px 10px}h1{font-size:20px}article{padding:12px}section{grid-template-columns:1fr;gap:0}button,a{font-size:13px;padding:6px 9px}th,td{font-size:12px;padding:6px 3px}body{font-size:14px}}
`;
document.head.append(style);
const main = document.createElement('main');
document.body.append(main);
main.innerHTML = `<header><div><small>CAD / SIMP • 500 N</small><h1>最小隅R 1 mm の曲面再構成</h1></div><a download="results.json">結果をJSON保存</a></header>
<nav></nav><article><div class="flex"><b id="shape"></b><span>固定端 x = 0 → 引張端 x = 60 mm</span></div>
<canvas aria-label="回転可能な3Dモデル"></canvas><div class="flex"><span>ドラッグで回転 · ピンチで拡大</span><span id="caption"></span></div></article>
<div id="data"></div>
<footer>元の外皮を全体再フィット。元頂点から新表面までの距離は最大 ${report.fit.maxSampleMm.toFixed(3)} mm。境界差は丸め後の基準形状からの差。<br>20°C、静的な一様引張。強度は検証用の仮定値各250 MPa、必要安全率2。製品の安全認証、疲労、き裂進展は対象外。</footer>`;
main.querySelector('a').href = URL.createObjectURL(
  new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' }),
);
const canvas = main.querySelector('canvas');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
renderer.setPixelRatio(2);
const camera = new THREE.OrthographicCamera(-40, 40, 30, -30, 0.1, 500);
camera.up.set(0, 0, 1);
camera.position.set(45, -100, 51);
const controls = new OrbitControls(camera, canvas);
controls.enablePan = false;
controls.minZoom = 0.6;
controls.maxZoom = 8;
const scene = new THREE.Scene();
scene.add(new THREE.HemisphereLight(0xf1fcff, 0x8ea4bb, 1.6));
const key = new THREE.DirectionalLight(0xfff8e8, 2.3);
key.position.set(60, -30, 100);
scene.add(key);
const fill = new THREE.DirectionalLight(0xc3eaff, 1.5);
fill.position.set(-50, -20, 10);
scene.add(fill);
const solid = new THREE.Mesh(
  new THREE.BufferGeometry(),
  new THREE.MeshStandardMaterial({ color: 0x308899, side: THREE.DoubleSide, roughness: 0.55 }),
);
solid.position.set(-30, -10, -10);
scene.add(solid);
const dot = new THREE.Mesh(
  new THREE.SphereGeometry(0.75, 22, 16),
  new THREE.MeshBasicMaterial({ color: 0xe85525 }),
);
solid.add(dot);
function render() {
  renderer.render(scene, camera);
}
controls.addEventListener('change', render);
new ResizeObserver(() => {
  const w = canvas.clientWidth,
    h = canvas.clientHeight,
    k = Math.max(37 / w, 21 / h);
  camera.left = -w * k;
  camera.right = w * k;
  camera.top = h * k;
  camera.bottom = -h * k;
  camera.updateProjectionMatrix();
  renderer.setSize(w, h, false);
  render();
}).observe(canvas);
const number = (x) => x.toFixed(4);
const percent = (x) => (x * 100).toFixed(3) + '%';
function show(c) {
  for (const b of main.querySelectorAll('button'))
    b.setAttribute('aria-pressed', String(b.name === (c?.name ?? 'original')));
  const { vertices, triangles } = c ? preview[c.name] : original;
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(vertices.flat(), 3));
  geo.setIndex(triangles.flat());
  geo.computeVertexNormals();
  solid.geometry.dispose();
  solid.geometry = geo;
  solid.material.flatShading = !c;
  solid.material.needsUpdate = true;
  dot.visible = !!c;
  const data = main.querySelector('#data');
  main.querySelector('#shape').textContent = c
    ? '体積率 ' +
      (100 * c.fraction).toFixed(5) +
      '% • 最小Rの測定値 ' +
      c.minSampledR.toFixed(3) +
      ' mm'
    : '元のSIMP外皮 • 1,518面';
  main.querySelector('#caption').textContent = c ? '🟠 最大ミーゼス応力の位置' : '未加工';
  if (!c) {
    data.textContent = '元形状には応力特異性の疑いがあり、安全判定は保留です。';
    render();
    return;
  }
  const l = c.levels[2];
  dot.position.fromArray(l.vmAt);
  render();
  const rows = c.levels
    .map(
      (q) =>
        `<tr><td>${q.level}</td><td>${q.elements}</td><td>${number(q.vm)}</td><td>${number(q.principal)}</td><td>${(q.displacement * 1000).toFixed(5)}</td></tr>`,
    )
    .join('');
  data.innerHTML = `<article><div class="flex"><h2>局所細分化</h2>${c.converged ? '<strong>2%以内</strong>' : '<em>未収束</em>'}</div><table><tr><th>段階</th><th>要素</th><th>ミーゼス<br>MPa</th><th>最大主応力<br>MPa</th><th>変位<br>μm</th></tr>${rows}</table>
 最終変化 ミーゼス ${percent(c.changes[1].vm)} ／ 最大主応力 ${percent(c.changes[1].principal)}</article>
 <article><h2>基準形状との比較</h2>境界偏差の上限 ${c.controlBound.toFixed(4)} mm ／ 測定値 ${c.sampledDeviation.toFixed(4)} mm<br>${c.error ? 'ミーゼス ' + percent(c.error.vm.relative) + ' ／ 最大主応力 ' + percent(c.error.principal.relative) + ' ／ 変位 ' + percent(c.error.displacement.relative) : '基準比較を保留'} ${c.accepted ? '<strong>2%以内</strong>' : '<em>判定保留</em>'}</article>
 <section>${['yield', 'brittle'].map((k, i) => `<article><h2>${i ? '脆性引張（未き裂材）' : '初降伏（延性材）'}</h2>${c[k].factor === undefined ? '<em>判定保留</em>' : '<div class="number">安全率 ' + c[k].factor.toFixed(2) + '</div>余裕率 ' + c[k].margin.toFixed(2) + ' ' + c[k].result}</article>`).join('')}</section>`;
}
for (const c of [null, ...report.cases]) {
  const b = document.createElement('button');
  b.name = c?.name ?? 'original';
  b.textContent = c ? (c.limit ? '上限 ' + c.limit + ' mm' : '基準形状') : '元形状';
  b.onclick = () => show(c);
  main.querySelector('nav').append(b);
}
show(report.cases[0]);
