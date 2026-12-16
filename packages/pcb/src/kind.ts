import { pcbOperations } from './kind-operations';
import { defineKind } from '@editor-platform/artifact-kinds';
import {
  f75Pi5Example,
  f76HatBoard,
  isPcbDocument,
  pcbStarter,
  type PcbDocument,
} from '@editor-platform/pcb-core';

/** PB8: what a new circuit board starts as. */
export const pcbTemplates = [
  { id: 'empty', label: 'Empty board', name: 'Circuit board' },
  { id: 'pi5', label: 'Raspberry Pi 5 form factor (F75)', name: 'Pi 5 form factor' },
  { id: 'hat', label: 'Sensor HAT+ (F76)', name: 'Sensor HAT+' },
] as const;
export type PcbTemplateId = (typeof pcbTemplates)[number]['id'];

/** The Circuit board kind. Options: `{ template }`, one of `pcbTemplates` (default empty). */
export const pcbKind = defineKind<PcbDocument>({
  kind: 'pcb',
  display: {
    family: 'cad',
    iconName: 'circuit',
    units: [
      { id: 'component', label: { ja: '部品', en: 'component' }, at: '/components' },
      { id: 'track', label: { ja: '配線', en: 'track' }, at: '/tracks' },
      { id: 'via', label: { ja: 'ビア', en: 'via' }, at: '/vias' },
      { id: 'zone', label: { ja: 'ベタ', en: 'zone' }, at: '/zones' },
      {
        id: 'net',
        label: { ja: 'ネット', en: 'net' },
        at: '/nets',
        // A pin is in one net and a name names one: the new net has its own name and no pins yet.
        sampleMember: (copy, _id, content) => {
          const names = new Set((content as PcbDocument).nets.map((n) => n.name));
          const net = copy as PcbDocument['nets'][number];
          let n = 2;
          while (names.has(`${net.name}_${n}`)) n++;
          return { ...net, name: `${net.name}_${n}`, pins: [] };
        },
      },
      { id: 'net-class', label: { ja: 'ネットクラス', en: 'net class' }, at: '/netClasses' },
      { id: 'footprint', label: { ja: 'フットプリント', en: 'footprint' }, at: '/footprints' },
      {
        id: 'hole',
        label: { ja: '穴', en: 'hole' },
        at: '/holes',
        // Holes lie in the board apart: the new one goes midway between two holes, at the first
        // such place the board accepts.
        sampleMember: (copy, _id, content) => {
          const doc = content as PcbDocument;
          const hole = copy as PcbDocument['holes'][number];
          for (const a of doc.holes)
            for (const b of doc.holes) {
              if (a.id >= b.id) continue;
              const at: [number, number] = [(a.at[0] + b.at[0]) / 2, (a.at[1] + b.at[1]) / 2];
              const candidate = { ...hole, at };
              if (isPcbDocument({ ...doc, holes: [...doc.holes, candidate] })) return candidate;
            }
          return copy;
        },
      },
    ],
  },
  area: 'engineering',
  label: 'Circuit board',
  icon: '▦',
  description: 'Lay out a printed circuit board: outline, layers and holes',
  creatable: true,
  create(count, options) {
    const template: PcbTemplateId =
      (options as { template?: PcbTemplateId } | undefined)?.template ?? 'empty';
    return {
      name: `${pcbTemplates.find((t) => t.id === template)!.name} ${count}`,
      content:
        template === 'pi5' ? f75Pi5Example() : template === 'hat' ? f76HatBoard() : pcbStarter(),
    };
  },
  validate: isPcbDocument,
  operations: pcbOperations,
});
