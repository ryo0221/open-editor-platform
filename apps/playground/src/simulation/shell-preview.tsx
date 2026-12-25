import { useMemo, useState } from 'react';
import type { FacetShell } from '@editor-platform/cad-core';

/** Orthographic preview for reviewing a proposed shell before entering CAD. */
export function ShellPreview({
  shell,
  thickness,
  clearance,
  highlight,
  diagnostic = false,
  domain,
  label,
}: {
  shell: FacetShell;
  domain?: FacetShell[];
  label?: string;
  highlight?: FacetShell;
  diagnostic?: boolean;
  clearance?: [number, number, number][];
  thickness?: { thin: number[]; unknown: number[] };
}) {
  const [angle, turn] = useState(0);
  const drawing = useMemo(() => {
    const u = Math.cos((angle * Math.PI) / 180),
      v = Math.sin((angle * Math.PI) / 180);

    const points = [
      ...shell.vertices,
      ...(clearance ?? []),
      ...(highlight?.vertices ?? []),
      ...(domain?.flatMap((s) => s.vertices) ?? []),
    ]
      .map(([x, y, z]) => [x * u - y * v, x * v + y * u, z])
      .map(([x, y, z]) => [
        (x - y) / Math.sqrt(2),
        (x + y - 2 * z) / Math.sqrt(6),
        (x + y + z) / Math.sqrt(3),
      ]);
    const range = (k: number) => {
      const values = points.map((p) => p[k]);
      return [Math.min(...values), Math.max(...values)];
    };
    const [left, right] = range(0),
      [top, bottom] = range(1);
    const scale = Math.min(284 / (right - left), 176 / (bottom - top));
    const project = (id: number) => {
      const [x, y] = points[id];
      return [150 + (x - (left + right) / 2) * scale, 96 + (y - (top + bottom) / 2) * scale]
        .map((x) => x.toFixed(2))
        .join(',');
    };
    const thin = new Set(thickness?.thin),
      unknown = new Set(thickness?.unknown);
    const faces = shell.triangles.flatMap((face, index) => {
      const [a, b, c] = face.map((i) => points[i]);
      const u = b.map((x, k) => x - a[k]),
        v = c.map((x, k) => x - a[k]);
      const normal = [
        u[1] * v[2] - u[2] * v[1],
        u[2] * v[0] - u[0] * v[2],
        u[0] * v[1] - u[1] * v[0],
      ];
      if (normal[2] <= 0) return [];
      const light =
        (-0.3 * normal[0] - 0.45 * normal[1] + 0.84 * normal[2]) / Math.hypot(...normal);
      return [
        {
          z: a[2] + b[2] + c[2],
          path: face.map(project).join(' '),
          fill: thin.has(index)
            ? '#dc2626'
            : unknown.has(index)
              ? '#eab308'
              : 'hsl(171 55% ' + Math.round(38 + light * 24) + '%)',
        },
      ];
    });
    return {
      faces: faces.sort((a, b) => a.z - b.z),
      overlay: highlight?.triangles.map((t) =>
        t.map((i) => project(shell.vertices.length + (clearance?.length ?? 0) + i)).join(' '),
      ),
      gap: clearance?.map((_, i) => project(shell.vertices.length + i)).join(' '),
    };
  }, [shell, thickness, clearance, angle, highlight, domain]);
  return (
    <>
      <svg
        viewBox="0 0 300 192"
        role="img"
        aria-label={label ?? '再構成立体の等角投影図'}
        style={{ width: '100%', background: '#f1f5f9', borderRadius: 6 }}
      >
        {drawing.faces.map(({ path, fill }, i) => (
          <polygon key={i} points={path} fill={fill} stroke={fill} strokeWidth=".4" />
        ))}
        {drawing.overlay?.map((path, i) => (
          <polygon
            key={'overlay' + i}
            points={path}
            fill="#f59e0b"
            fillOpacity={0.78}
            stroke="#b45309"
            strokeWidth=".35"
          />
        ))}
        {drawing.gap && (
          <polyline
            points={drawing.gap}
            stroke="#b91c1c"
            strokeWidth="4"
            strokeLinecap="round"
            aria-label={diagnostic ? '隅Rの不足位置と干渉候補' : '殻間最小距離'}
          />
        )}
      </svg>
      {diagnostic && (
        <label>
          投影の回転 {angle}°
          <input
            type="range"
            min="0"
            max="360"
            step="5"
            value={angle}
            onChange={(e) => turn(Number(e.target.value))}
          />
        </label>
      )}
    </>
  );
}
