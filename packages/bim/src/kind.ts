import { bimOperations } from './kind-operations';
import { defineKind } from '@editor-platform/artifact-kinds';
import {
  bimStarter,
  isBimDocument,
  type BimDocument,
  type BimLevel,
  type BimWallJoin,
  type Vec2,
} from '@editor-platform/bim-core';

/** The Building kind (docs/kind-registry-design.md). */
export const bimKind = defineKind<BimDocument>({
  kind: 'bim',
  display: {
    family: 'bim',
    iconName: 'bim',
    units: [
      { id: 'member', label: { ja: '部材', en: 'building element' }, at: '/elements' },
      {
        id: 'level',
        label: { ja: '階', en: 'level' },
        at: '/levels',
        // Levels keep a storey apart: the new one goes a storey above the top one.
        sampleMember: (copy, _id, content) => {
          const top = Math.max(...(content as BimDocument).levels.map((l) => l.elevationMm));
          return { ...(copy as BimLevel), elevationMm: top + 3000 };
        },
      },
      { id: 'grid', label: { ja: '通り芯', en: 'grid' }, at: '/grids' },
      { id: 'type', label: { ja: 'タイプ', en: 'type' }, at: '/types' },
      { id: 'material', label: { ja: '材料', en: 'material' }, at: '/materials' },
      {
        id: 'join',
        label: { ja: '取り合い', en: 'join' },
        at: '/joins',
        // One join per pair of walls, and joined walls touch: the new one joins two straight
        // walls no join pairs yet where one ends on the other (`through` runs on).
        sampleMember: (copy, _id, content) => {
          const doc = content as BimDocument;
          const joined = new Set(doc.joins.map((j) => [...j.walls].sort().join(' ')));
          const walls = doc.elements.flatMap((e) =>
            e.kind === 'wall' && !e.bulge && 'xy' in e.start && 'xy' in e.end
              ? [{ id: e.id, a: e.start.xy, b: e.end.xy }]
              : [],
          );
          for (const w of walls)
            for (const on of walls)
              if (
                w.id !== on.id &&
                !joined.has([w.id, on.id].sort().join(' ')) &&
                (onSegment(w.a, on.a, on.b) || onSegment(w.b, on.a, on.b))
              )
                return {
                  ...(copy as BimWallJoin),
                  walls: [w.id, on.id],
                  kind: 'butt',
                  through: on.id,
                };
          return copy;
        },
        // The fields are walls and a kind: a butt join becomes a miter and back.
        sampleChange: (copy) => {
          const { through, ...join } = copy as BimWallJoin;
          return join.kind === 'butt'
            ? { ...join, kind: 'miter' }
            : { ...join, kind: 'butt', through: through ?? join.walls[1] };
        },
      },
      { id: 'view', label: { ja: 'ビュー', en: 'view' }, at: '/views' },
      { id: 'property-set', label: { ja: '属性セット', en: 'property set' }, at: '/propertySets' },
    ],
  },
  area: 'engineering',
  label: 'Building',
  icon: '⌂',
  description: 'Model a building by levels, elements and types',
  creatable: true,
  create: (count) => ({ name: `Building ${count}`, content: bimStarter() }),
  validate: isBimDocument,
  operations: bimOperations,
});

/** Whether `p` lies on the segment a–b (within 1 mm). */
function onSegment(p: Vec2, a: Vec2, b: Vec2): boolean {
  const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
  const length = Math.hypot(dx, dy);
  if (!length) return false;
  const cross = Math.abs((p[0] - a[0]) * dy - (p[1] - a[1]) * dx) / length;
  const t = ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (length * length);
  return cross <= 1 && t >= 0 && t <= 1;
}
