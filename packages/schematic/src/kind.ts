import { schematicOperations } from './kind-operations';
import { defineKind } from '@editor-platform/artifact-kinds';
import {
  isSchematicDocument,
  schematicStarter,
  type SchematicDocument,
} from '@editor-platform/schematic-core';

/** The Schematic kind (docs/kind-registry-design.md). */
export const schematicKind = defineKind<SchematicDocument>({
  kind: 'schematic',
  display: {
    family: 'diagram',
    iconName: 'circuit',
    units: [
      {
        id: 'part',
        label: { ja: '部品', en: 'part' },
        at: '/parts',
        // A reference designator names one part: the new one takes the next free number.
        sampleMember: (copy, _id, content) => {
          const part = copy as SchematicDocument['parts'][number];
          const refs = new Set((content as SchematicDocument).parts.map((p) => p.ref));
          const prefix = part.ref.replace(/\d+$/, '');
          let n = 1;
          while (refs.has(`${prefix}${n}`)) n++;
          return { ...part, ref: `${prefix}${n}` };
        },
      },
      {
        id: 'wire',
        label: { ja: '配線', en: 'wire' },
        at: '/wires',
        // Points are on the grid: the wire's last point moves one grid step on along it.
        sampleChange: (copy) => {
          const wire = copy as SchematicDocument['wires'][number];
          const points = wire.points.map((p) => [...p] as [number, number]);
          const [a, b] = [points[points.length - 2], points[points.length - 1]];
          const axis = a[0] === b[0] ? 1 : 0;
          b[axis] = round(b[axis] + (b[axis] >= a[axis] ? GRID : -GRID));
          return { ...wire, points };
        },
      },
      {
        id: 'label',
        label: { ja: 'ラベル', en: 'label' },
        at: '/labels',
        // The name is the net's: the label turns a quarter instead.
        sampleChange: (copy) => quarterTurn(copy as SchematicDocument['labels'][number]),
      },
      {
        id: 'junction',
        label: { ja: '接続点', en: 'junction' },
        at: '/junctions',
        sampleChange: (copy) => {
          const junction = copy as SchematicDocument['junctions'][number];
          return { ...junction, at: [round(junction.at[0] + GRID), junction.at[1]] };
        },
      },
      {
        id: 'power',
        label: { ja: '電源', en: 'power' },
        at: '/powers',
        sampleChange: (copy) => quarterTurn(copy as SchematicDocument['powers'][number]),
      },
      { id: 'symbol', label: { ja: '記号', en: 'symbol' }, at: '/symbols' },
    ],
  },
  area: 'engineering',
  label: 'Schematic',
  icon: '⏚',
  description: 'Draw a circuit: symbols, wires, net labels and power ports',
  creatable: true,
  create: (count) => ({ name: `Schematic ${count}`, content: schematicStarter() }),
  validate: isSchematicDocument,
  operations: schematicOperations,
});

/** The sheet grid (mm, 0.1 inch). */
const GRID = 2.54;
const round = (mm: number) => Math.round(mm * 100) / 100;
const quarterTurn = <T extends { rotationDeg: number }>(item: T): T => ({
  ...item,
  rotationDeg: ((item.rotationDeg + 90) % 360) as T['rotationDeg'],
});
