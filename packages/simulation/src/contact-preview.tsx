import { useState } from 'react';

export type ContactPatch = {
  triangles: number[];
  faces: number[];
  start: number[][];
  end: number[][];
};

/** Quadratic boundary samples in the source STEP frame. The slider shows
 * interpolation of the two patches, not a predicted time of contact. */
export function ContactPreview({ patch }: { patch: ContactPatch }) {
  const [yaw, turn] = useState(35);
  const [pitch, tilt] = useState(25);
  const [percent, move] = useState(100);
  const { start, end } = patch;
  if (
    ![start, end].every(
      (points) =>
        Array.isArray(points) &&
        points.length === 12 &&
        points.every((p) => Array.isArray(p) && p.length === 3 && p.every(Number.isFinite)),
    )
  )
    return null;
  const a = (yaw * Math.PI) / 180,
    b = (pitch * Math.PI) / 180;
  const points = start.map((v, i) => {
    const [x, y, z] = v.map((x, k) => x + ((end[i]![k]! - x) * percent) / 100) as [
      number,
      number,
      number,
    ];
    return [
      x * Math.cos(a) - y * Math.sin(a),
      (x * Math.sin(a) + y * Math.cos(a)) * Math.sin(b) - z * Math.cos(b),
    ] as const;
  });
  const xs = points.map((p) => p[0]),
    ys = points.map((p) => p[1]);
  const width = Math.max(...xs) - Math.min(...xs),
    height = Math.max(...ys) - Math.min(...ys);
  const scale = Math.min(276 / Math.max(width, 1e-9), 164 / Math.max(height, 1e-9));
  const project = (i: number) =>
    [
      150 + (xs[i]! - Math.min(...xs) - width / 2) * scale,
      90 + (ys[i]! - Math.min(...ys) - height / 2) * scale,
    ].join(',');
  return (
    <span style={{ display: 'block' }}>
      <svg
        viewBox="0 0 300 180"
        aria-label="接触候補の二次三角形"
        role="img"
        style={{ width: '100%', background: '#eef4f8' }}
      >
        {['#006ea6', '#cb4331'].map((color, i) =>
          [
            [0, 3, 5],
            [1, 4, 3],
            [2, 5, 4],
            [3, 4, 5],
          ].map((ids, j) => (
            <polygon
              key={i * 4 + j}
              points={ids.map((k) => project(i * 6 + k)).join(' ')}
              stroke={color}
              fill={color}
              fillOpacity=".35"
            />
          )),
        )}
      </svg>
      青と赤は表示順の2面です。中間節点を結んだ近似図です。
      <label>
        回転
        <input
          type="range"
          min="-180"
          max="180"
          value={yaw}
          onChange={(e) => turn(+e.target.value)}
        />
      </label>
      <label>
        傾き
        <input
          type="range"
          min="-90"
          max="90"
          value={pitch}
          onChange={(e) => tilt(+e.target.value)}
        />
      </label>
      <label>
        境界移動 {percent}%
        <input type="range" value={percent} onChange={(e) => move(+e.target.value)} />
      </label>
    </span>
  );
}
