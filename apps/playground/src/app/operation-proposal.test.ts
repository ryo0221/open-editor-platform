import { describe, expect, it } from 'vitest';
import { createRelationGraph } from '@editor-platform/structured-graph/model';
import type { Content } from '../model';
import { prepareDemoProposal, recheckDemoProposal } from './operation-proposal';

// agent-operations-design §2.5: the Playground adoption path runs recheckPrepared right before
// adopting, with the kind, platform and diff adapter the proposal was prepared with.
const graph = createRelationGraph() as unknown as Content;
const request = {
  artifact: { artifactId: 'g', versionId: 'v1' },
  liveRevision: { sessionId: 's', revision: 1 },
  operation: 'external-demo',
  input: null,
} as never;

describe('Playground operation proposals: recheck before adoption', () => {
  it('gives the prepared result while the record holds', async () => {
    const made = (await prepareDemoProposal('structured-graph', graph, request))!;
    const result = await recheckDemoProposal('structured-graph', made.prepared, {
      content: graph,
      artifactId: 'g',
      versionId: 'v1',
    });
    expect(result).toEqual(made.value.commands[0].apply(graph));
  });

  it('refuses a changed source, another version, another kind and a tampered record', async () => {
    const made = (await prepareDemoProposal('structured-graph', graph, request))!;
    const here = { content: graph, artifactId: 'g', versionId: 'v1' };
    const changed = made.value.commands[0].apply(graph);
    await expect(
      recheckDemoProposal('structured-graph', made.prepared, { ...here, content: changed }),
    ).rejects.toThrow('stale-source');
    await expect(
      recheckDemoProposal('structured-graph', made.prepared, { ...here, versionId: 'v2' }),
    ).rejects.toThrow('stale-source');
    await expect(recheckDemoProposal('design', made.prepared, here)).rejects.toThrow(
      'contract-changed',
    );
    await expect(
      recheckDemoProposal('structured-graph', { ...made.prepared, resultHash: 'sha256:0' }, here),
    ).rejects.toThrow('tampered');
  });
});
