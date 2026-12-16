import { constructionOperations } from './kind-operations';
import { defineKind } from '@editor-platform/artifact-kinds';
import { bimContentHash, type BimDocument } from '@editor-platform/bim-core';
import {
  isConstructionDocument,
  newConstruction,
  type ConstructionDocument,
} from '@editor-platform/construction-core';

type Lift = NonNullable<NonNullable<ConstructionDocument['site']>['lifts']>[number];

/** The saved Building version a new schedule plans (the `create` option). */
export interface ConstructionSource {
  kind: 'construction';
  artifactId: string;
  versionId: string;
  content: BimDocument;
}

const today = () => {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};

/** A new schedule of the choice: no tasks, starting today, Monday to Saturday worked. */
export function newConstructionSchedule(
  choice: Pick<ConstructionSource, 'artifactId' | 'versionId' | 'content'>,
  name: string,
  startDate = today(),
): { doc: ConstructionDocument; retained: { contentHash: string; content: BimDocument } } {
  const contentHash = bimContentHash(choice.content);
  const doc = newConstruction(
    name,
    { artifactId: choice.artifactId, versionId: choice.versionId, contentHash },
    startDate,
  );
  return { doc, retained: { contentHash, content: structuredClone(choice.content) } };
}

/** The Construction schedule kind. Options: the `ConstructionSource` to plan. */
export const constructionKind = defineKind<ConstructionDocument>({
  kind: 'construction',
  display: {
    family: 'bim',
    iconName: 'construction',
    units: [
      { id: 'task', label: { ja: '作業', en: 'task' }, at: '/tasks' },
      { id: 'earthwork', label: { ja: '土工', en: 'earthwork' }, at: '/site/earthworks' },
      { id: 'temporary', label: { ja: '仮設', en: 'temporary work' }, at: '/site/temporaries' },
      { id: 'crane', label: { ja: 'クレーン', en: 'crane' }, at: '/site/cranes' },
      {
        id: 'lift',
        label: { ja: '揚重', en: 'lift' },
        at: '/site/lifts',
        // An element is lifted once: the new lift takes one a building task has not lifted yet.
        sampleMember: (copy, _id, content) => {
          const doc = content as ConstructionDocument;
          const lifted = new Set(doc.site?.lifts?.map((l) => l.elementId));
          for (const task of doc.tasks)
            if (task.action === 'construct')
              for (const elementId of task.elementIds)
                if (!lifted.has(elementId))
                  return { ...(copy as Lift), taskId: task.id, elementId };
          return copy;
        },
        // The fields are references and a point: the load is picked 1 mm higher.
        sampleChange: (copy) => {
          const lift = copy as Lift;
          return { ...lift, pick: [lift.pick[0], lift.pick[1], lift.pick[2] + 1] };
        },
      },
    ],
  },
  area: 'engineering',
  label: 'Construction schedule',
  icon: '⛏',
  description: 'Plan when each element of a saved building is built, day by day in 3D',
  creatable: true,
  create(count, options) {
    const choice = options as ConstructionSource | undefined;
    if (choice?.kind !== 'construction')
      throw new Error('Choose a saved Building version to schedule');
    const { doc, retained } = newConstructionSchedule(choice, `Construction schedule ${count}`);
    return { name: doc.name, content: doc, extras: { constructionSources: [retained] } };
  },
  validate: isConstructionDocument,
  operations: constructionOperations,
});
