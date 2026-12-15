import { initialContent, saveContent } from './model-adapters.mjs';
// One job, one process. No access to Host storage, credentials or the network.
import process from 'node:process';
import { readFileSync } from 'node:fs';
import { commitVersion, createArtifact, updateDraft } from '@editor-platform/artifact-core';
import { EditorSession } from '@editor-platform/editor-core';
import { createHeadless, matchesPrepared, contentHash } from './sdk/index.js';

async function execute({
  task,
  kind,
  starter,
  inputs,
  current,
  proposal,
  prepared,
  parent,
  actor,
}) {
  const sdk = await createHeadless(inputs);
  const refuse = (reason) => ({ error: reason });
  if (task === 'create') {
    const initial = sdk.create(kind, 1);
    if (initial.extras) return refuse('unsupported-template');
    const artifact = createArtifact(
      kind,
      initial.name,
      initialContent(sdk, kind, initial.content, starter),
    );
    return { version: (await commitVersion(artifact, actor, 'create')).versions[0] };
  }
  if (task === 'prepare') {
    const result = await sdk.prepare(kind, current, proposal);
    return result.status === 'ready' ? { prepared: result } : refuse(result.reason);
  }
  if (
    current.base.contentHash !== (await contentHash(current.content)) ||
    !sdk.validate(kind, current.content)
  )
    return refuse('invalid-source');
  let content;
  if (task === 'save') {
    if (!actor.startsWith('human/')) return refuse('human-only');
    content = saveContent(kind, current.content, proposal.operations);
    if (!sdk.validate(kind, content)) return refuse('invalid-content');
  } else if (task === 'accept') {
    const { record, result } = prepared;
    const checked = await sdk.recheck(kind, record, current);
    if (!checked.ok) return refuse(checked.reason);
    if (
      !(await matchesPrepared(record, result)) ||
      !(await matchesPrepared(record, checked.result))
    )
      return refuse('result-changed');
    content = checked.result;
  } else if (task === 'undo') {
    if (
      parent.contentHash !== (await contentHash(parent.content)) ||
      !sdk.validate(kind, parent.content)
    )
      return refuse('invalid-history');
    // Reconstruct the single accepted transaction from its two immutable versions.
    const session = new EditorSession(parent.content);
    session.execute({ type: 'restore', label: 'Accepted version', apply: () => current.content });
    content = session.undo();
  } else return refuse('unknown-task');
  const artifact = createArtifact(kind, kind, current.content);
  artifact.id = current.base.artifactId;
  artifact.draft.baseVersionId = current.base.versionId;
  return {
    version: (await commitVersion(updateDraft(artifact, content), actor, task)).versions[0],
  };
}
try {
  const out = await execute(JSON.parse(readFileSync(0, 'utf8')));
  process.stdout.write(JSON.stringify(out));
} catch (error) {
  if (error instanceof RangeError && error.message === 'Array buffer allocation failed')
    throw error;
  process.stdout.write(JSON.stringify({ error: 'invalid-input' }));
}
