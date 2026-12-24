# @editor-platform/research

The React Surface of the Research Editor: eight views of one study, and its kind for a Host's
registry. The model, the rules and the analysis are in
[`@editor-platform/research-core`](../research-core/README.md). See the
[guide](../../docs/research/guide.md) for how it is used and the
[design](../../docs/research/design.md) for its rules.

| Entry      | Content                                                                                                          |
| ---------- | ---------------------------------------------------------------------------------------------------------------- |
| `.`        | `ResearchSurface`, `ResearchView` and the props of the Surface. The entry brings its CSS, limited to `.research` |
| `./kind`   | `researchKind`: validation, `research.edits` proposals with their review diff, and display units                 |
| `./sample` | The synthetic study of `research-core`                                                                           |

```tsx
import { ResearchSurface } from '@editor-platform/research';
import { prepareResearchEdit } from '@editor-platform/research-core';

<ResearchSurface
  content={content}
  inputs={inputs} // an EditorInputs; flush it before saving, Undo or a switch to read-only, and
  // refuse a proposal while it has pending input
  readOnly={readOnly}
  prepareEdit={(edits) => {
    try {
      return prepareResearchEdit(session.content, edits);
    } catch (error) {
      return { reason: (error as Error).message };
    }
  }}
  execute={(command) => run(command)} // false when the Host refuses it
  onSelection={(addresses) => {}}
  onDownload={(name, text) => {}} // without it no CSV export is offered
/>;
```

The Host keeps the session, the versions, the storage and the permissions. `execute` runs the
prepared command as it is; do not prepare it again. It throws `stale-edit` when the content has
changed since, which the Host puts into words. The container needs a height; the layout follows the
width of the container, not of the window.

A proposal is one `research.edits` operation that holds every edit, for example:

```json
[
  {
    "type": "put",
    "collection": "themes",
    "item": { "id": "T9", "label": "…", "questionLineageIds": [] }
  },
  { "type": "order", "collection": "themes", "ids": ["T9", "T1", "T2", "T3"] }
]
```

Prepare it with `prepareOperations` and check it with `recheckPrepared` before applying it. A
proposal cannot write a confirmation of a finding or change a stored observation.

`tests/fixtures/research` is a complete Host outside the Playground:
`npx vite --config vite.research.config.ts`.
