import { useEffect, useRef, useState } from 'react';

type Node = [number, number, number, number];
export type PressurePatch = {
  complete: boolean;
  pressureTriangles?: [Node, Node, Node][];
  areaMm2?: number;
  integratedPressureN?: number;
};

function draw(
  canvas: HTMLCanvasElement,
  cells: NonNullable<PressurePatch['pressureTriangles']>,
  yaw: number,
  pitch: number,
  peak: number,
) {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const { width, height } = canvas;
  const image = ctx.createImageData(width, height);
  const depth = new Float64Array(width * height).fill(-Infinity);
  const sy = Math.sin(yaw),
    cy = Math.cos(yaw),
    sp = Math.sin(pitch),
    cp = Math.cos(pitch);
  let left = Infinity,
    right = -Infinity,
    top = Infinity,
    bottom = -Infinity;
  const projected = cells.map((face) =>
    face.map(([x, y, z, p]) => {
      const d = cy * x + sy * y;
      const u = cy * y - sy * x,
        v = sp * d - cp * z;
      left = Math.min(left, u);
      right = Math.max(right, u);
      top = Math.min(top, v);
      bottom = Math.max(bottom, v);
      return { u, v, d: cp * d + sp * z, p };
    }),
  );
  const scale = Math.min(
    (width - 30) / Math.max(right - left, 1e-12),
    (height - 30) / Math.max(bottom - top, 1e-12),
  );
  for (const face of projected) {
    for (const a of face) {
      a.u = width / 2 + scale * (a.u - (left + right) / 2);
      a.v = height / 2 + scale * (a.v - (top + bottom) / 2);
    }
    const [a, b, c] = face as [(typeof face)[number], (typeof face)[number], (typeof face)[number]];
    const bx = b.u - a.u,
      by = b.v - a.v,
      cx = c.u - a.u,
      cy2 = c.v - a.v;
    const det = bx * cy2 - by * cx;
    if (Math.abs(det) < 1e-10) continue;
    const x0 = Math.ceil(Math.min(a.u, b.u, c.u)),
      x1 = Math.max(a.u, b.u, c.u);
    const y0 = Math.ceil(Math.min(a.v, b.v, c.v)),
      y1 = Math.max(a.v, b.v, c.v);
    for (let y = y0; y <= y1; y++)
      for (let x = x0; x <= x1; x++) {
        const s = ((x - a.u) * cy2 - (y - a.v) * cx) / det,
          t = ((y - a.v) * bx - (x - a.u) * by) / det;
        const r = 1 - s - t;
        if (Math.min(s, t, r) < -1e-9) continue;
        const i = y * width + x,
          d = r * a.d + s * b.d + t * c.d;
        if (d <= depth[i]!) continue;
        depth[i] = d;
        const f = (r * a.p + s * b.p + t * c.p) / peak;
        image.data[4 * i] = 255 * Math.min(1, 2 * f);
        image.data[4 * i + 1] = 65 + 150 * (1 - Math.abs(2 * f - 1));
        image.data[4 * i + 2] = 230 * Math.min(1, 2 * (1 - f));
        image.data[4 * i + 3] = 255;
      }
  }
  ctx.putImageData(image, 0, 0);
}

export function PressureSurface({ patch }: { patch: PressurePatch }) {
  const [yaw, rotate] = useState(35);
  const [pitch, tilt] = useState(25);
  const ref = useRef<HTMLCanvasElement>(null);
  const cells = patch.pressureTriangles;
  const peak = cells?.reduce((v, [a, b, c]) => Math.max(v, a[3], b[3], c[3]), 0) ?? 0;
  useEffect(() => {
    if (!ref.current || !cells || !peak) return;
    draw(ref.current, cells, (yaw * Math.PI) / 180, (pitch * Math.PI) / 180, peak);
  }, [cells, yaw, pitch, peak]);
  if (!patch.complete)
    return <span> 接触域の境界が閉じていないため面圧分布の評価は保留です。</span>;
  if (!cells?.length || !peak) return null;
  return (
    <span style={{ display: 'block', maxWidth: 360 }}>
      変形後の接触域 {patch.areaMm2?.toPrecision(5)} mm²、面圧積分{' '}
      {patch.integratedPressureN?.toPrecision(5)} N
      <canvas
        role="img"
        aria-label="変形後の接触面圧の3D表示"
        ref={ref}
        width={480}
        height={360}
        style={{ display: 'block', width: '100%', background: '#eff4fa' }}
      />
      <span
        style={{
          display: 'block',
          height: 8,
          background: 'linear-gradient(90deg,rgb(0,65,230),rgb(255,215,230),rgb(255,65,0))',
        }}
      />
      面圧 0 ～ {peak.toFixed(3)} MPa
      <label style={{ display: 'block' }}>
        方位角 {yaw}°{' '}
        <input
          type="range"
          min="-180"
          max="180"
          value={yaw}
          onChange={(e) => rotate(Number(e.currentTarget.value))}
        />
      </label>
      <label style={{ display: 'block' }}>
        仰角 {pitch}°{' '}
        <input
          type="range"
          min="-90"
          max="90"
          value={pitch}
          onChange={(e) => tilt(Number(e.currentTarget.value))}
        />
      </label>
    </span>
  );
}
