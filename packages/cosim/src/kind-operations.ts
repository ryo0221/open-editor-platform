import {
  patchOnlyOperations,
  replaceRequest,
  type KindOperations,
} from '@editor-platform/artifact-kinds/operations';
import {
  cosimSelfHoldBindings,
  validateCosim,
  type CosimDocument,
} from '@editor-platform/cosim-core';

/**
 * Co-simulation operations (docs/agent-operations-design.md K2, O4): the document is a name, two
 * pinned source versions and the bindings, replaced whole after `validateCosim`, so an agent
 * writes through the shared `content.patch` into the name and the bindings only. Which schematic
 * and ladder versions run together stays with people.
 */
export const COSIM_WRITABLE = ['/name', '/bindings/**'] as const;

export function cosimChangeProblems(_before: CosimDocument, after: CosimDocument) {
  return validateCosim(after).map((d) => `cosim: ${d.code} at ${d.path}`);
}

/** A saved co-simulation over pinned sample versions (the self-hold example's bindings). */
export function cosimSample(): CosimDocument {
  const ref = (name: string) => ({
    artifactId: `sample-${name}`,
    versionId: `sample-${name}-v1`,
    contentHash: `sample-${name}-hash`,
  });
  return {
    schemaVersion: 1,
    name: 'Self hold on the LED board',
    schematic: ref('schematic'),
    ladder: ref('ladder'),
    bindings: cosimSelfHoldBindings(),
  };
}

const nextPull = { up: 'down', down: 'none', none: 'up' } as const;

/** Change the pull resistor of the selected (or first) input binding that names one. */
function example(content: CosimDocument, selected: readonly string[]) {
  const withPull = content.bindings
    .map((b, i) => ({ b, i }))
    .filter(({ b }) => b.kind === 'input' && b.pull !== undefined);
  const hit = withPull.find(({ b }) => selected.includes(b.variable)) ?? withPull[0];
  if (!hit) return undefined;
  const before = hit.b.pull!;
  const after = nextPull[before];
  return {
    summary: `${hit.b.variable} のプルを ${before} から ${after} にする`,
    operations: [replaceRequest([{ path: `/bindings/${hit.i}/pull`, before, after }])],
  };
}

export const cosimOperations: KindOperations<CosimDocument> = {
  ...patchOnlyOperations<CosimDocument>(COSIM_WRITABLE, cosimChangeProblems),
  conformance: {
    content: cosimSample,
    operationsFor: (content) => example(content, [])?.operations ?? [],
    outside: [
      replaceRequest([
        { path: '/ladder/versionId', before: 'sample-ladder-v1', after: 'sample-ladder-v2' },
      ]),
    ],
    example,
  },
};
