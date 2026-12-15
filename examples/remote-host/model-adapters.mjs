// Pure model adapters for registered kinds. Keep the SDK schema, validation
// and the same artifact identity when moving between workspaces.
import { applyDimensions } from './cad-dimensions.mjs';
import { applyOwner } from './owner-operations.mjs';
import { f02Plate } from '@editor-platform/cad-core';
import { f170SmallLine } from '@editor-platform/factory-core';
import { insertDesignPage } from '@editor-platform/design/pagination';

import { createAnimationLayer2 } from '@editor-platform/animation-core/v2';

// A deterministic, editable example gives the proposer an existing target.
// New layers, references and resources remain outside the agent's authority.
const adapters = new Map([
  [
    'cad',
    {
      name: 'plate',
      save: applyDimensions,
      apply: ({ kernelProfile }) => ({ ...f02Plate(), kernelProfile }),
    },
  ],
  ['factory', { apply: f170SmallLine }],
  [
    'animation',
    {
      apply(content) {
        const root = content.compositions[0];
        const box = createAnimationLayer2('rect', 'box', root.duration);
        return {
          ...content,
          compositions: [
            {
              ...root,
              layers: [box],
              tracks: [
                {
                  id: 'box-x',
                  layerId: box.id,
                  property: 'x',
                  keys: [
                    { id: 'start', tick: 0, value: 80, easing: { type: 'linear' } },
                    {
                      id: 'end',
                      tick: content.ticksPerSecond,
                      value: 400,
                      easing: { type: 'linear' },
                    },
                  ],
                },
              ],
            },
          ],
        };
      },
    },
  ],
  ['design', insertDesignPage({ x: 0, y: 0, width: 600, height: 800 }, 'page-1')],
]);

export function initialContent(sdk, kind, initial, name) {
  const starter = adapters.get(kind);
  if (!starter || starter.name !== name) return initial;
  const content = starter.apply(initial);
  if (!sdk.validate(kind, content)) throw Error('invalid-template');
  return content;
}

export function saveContent(kind, before, operations) {
  const save = adapters.get(kind)?.save ?? applyOwner;
  return save(kind, before, operations);
}
