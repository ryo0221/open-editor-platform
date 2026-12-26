import { createHash } from 'node:crypto';
import { expect, it } from 'vitest';
import { createArtifact, commitVersion } from '@editor-platform/artifact-core';
import { EditorSession } from '@editor-platform/editor-core';
import { actor, reservation } from '@editor-platform/editor-host/asset-port/testing';
import { createAudioDocument, encodePcmWav } from '@editor-platform/video-core/audio';
import { time } from '@editor-platform/video-core';
import { createPlaygroundAssetHost } from './index';
import { editAudio, importLeasedWav, leasedWaveform } from './audio';

const range = { space: 'source-media' as const, start: 0, end: 4 };
async function setup(bits: 16 | 24 = 16) {
  const wav = encodePcmWav(
    { planes: [Float32Array.of(-0.5, 0.25, 0, 0.75)], first: 0, rate: 44100 },
    range,
    bits,
    4096,
  );
  const sha256 = createHash('sha256').update(wav).digest('hex');
  const projectId = 'test-project';
  const metadata = { mediaType: 'audio/wav', sha256, byteLength: wav.length };
  const asset = {
    projectId,
    assetId: 'src',
    source: { artifact: 'as', version: 'v1', hash: sha256 },
    ...metadata,
  };
  const request = { asset, runId: 'audio-run', range: { start: 0, endExclusive: wav.length } };
  const controller = new AbortController();
  let allowed = true;
  const host = createPlaygroundAssetHost({
    physicalBytes: 4096,
    projectQuotas: new Map([[projectId, { physicalBytes: 4096, logicalBytes: 4096 }]]),
    leaseMs: 30000,
    maxBufferedBytes: 4096,
    maxReadBytes: 4096,
    mayIngest: () => true,
    authority: {
      authorize: () => (allowed ? { expiresAt: Date.now() + 60000 } : 'authorization-revoked'),
      isCurrent: () => true,
      disclosure: () => undefined,
    },
  });
  expect(
    await host.ingest(
      actor,
      projectId,
      metadata,
      new Blob([Uint8Array.from(wav)]),
      controller.signal,
    ),
  ).toMatchObject({ status: 'stored' });
  host.catalog.retainOriginalReference(asset);
  expect(await host.runs.reserve(reservation(request), Date.now() + 30000)).toMatchObject({
    status: 'reserved',
  });
  const loan = {
    request,
    signal: controller.signal,
    maxBufferedBytes: 4096,
    port: host.loans.forActor(actor),
    isCurrent: () => true,
  };
  const local = { session: new EditorSession(createAudioDocument()), mayEdit: () => true };
  return {
    loan,
    local,
    controller,
    revoke: () => {
      allowed = false;
    },
  };
}
it.each([16, 24] as const)(
  'edits a leased %i-bit WAV and reopens the fixed version using Host authority',
  async (bits) => {
    const { local, loan, revoke } = await setup(bits);
    const sourceId = await importLeasedWav(local, loan);
    const { session } = local;
    const before = session.content;
    editAudio(local, [
      { type: 'stem.add', id: 'A', name: 'A' },
      {
        type: 'clip.add',
        id: 'c',
        sourceId,
        stemId: 'A',
        start: { space: 'timeline', time: time(0) },
        source: range,
      },
      { type: 'clip.gain-pan', id: 'c', gain: 0.5, pan: 0.1 },
    ]);
    const after = session.content;
    expect(after.clips[0]).toMatchObject({ id: 'c', stemId: 'A', sourceId, gain: 0.5 });
    session.undo();
    expect(session.content).toEqual(before);
    session.redo();
    expect(session.content).toEqual(after);
    const saved = await commitVersion(createArtifact('audio', 'audio', after), null, null);
    const reopened = JSON.parse(JSON.stringify(saved.versions[0]!.content));
    const bins = await leasedWaveform(reopened, sourceId, loan, range, 2);
    expect(bins[0]!.channels[0]).toEqual({ min: -0.5, max: 0.25 });
    expect(bins[1]!.source).toEqual({ ...range, start: 2 });
    revoke();
    await expect(leasedWaveform(reopened, sourceId, loan, range, 2)).rejects.toThrow();
    expect(saved.versions[0]!.content).toEqual(session.content);
  },
);
it('rejects read-only imports, stale drafts, and a failed compound edit without a partial change', async () => {
  const { loan, local } = await setup();
  await expect(importLeasedWav({ ...local, mayEdit: () => false }, loan)).rejects.toThrow(
    'access-denied',
  );
  const pending = importLeasedWav(local, loan);
  editAudio(local, [{ type: 'stem.add', id: 'B', name: 'B' }]);
  await expect(pending).rejects.toThrow('stale-draft');
  const snapshot = local.session.content;
  expect(snapshot.sources).toHaveLength(0);
  expect(() =>
    editAudio(local, [
      { type: 'stem.rename', id: 'B', name: 'new' },
      { type: 'clip.remove', id: 'missing' },
    ]),
  ).toThrow();
  expect(local.session.content).toEqual(snapshot);
  local.session.undo();
  expect(local.session.content).toEqual(createAudioDocument());
});
it('does not widen partial grants, ignore the buffer budget or accept cancellation', async () => {
  const { local, loan, controller } = await setup();
  await expect(importLeasedWav(local, { ...loan, maxBufferedBytes: 3 })).rejects.toThrow(
    'whole-wav-required',
  );
  await expect(
    importLeasedWav(local, {
      ...loan,
      request: { ...loan.request, range: { start: 0, endExclusive: 2 } },
    }),
  ).rejects.toThrow('whole-wav-required');
  controller.abort();
  await expect(importLeasedWav(local, loan)).rejects.toThrow();
  expect(local.session.content).toEqual(createAudioDocument());
});

it('rejects a different original and revocation during a read, before committing', async () => {
  const { loan, local } = await setup();
  const source = await importLeasedWav(local, loan);
  const other = await setup(24);
  await expect(
    leasedWaveform(local.session.content, source, other.loan, range, 1),
  ).rejects.toThrow();
  let current = true;
  const original = other.loan.port;
  const revoke = {
    ...other.loan,
    isCurrent: () => current,
    port: {
      openLease: original.openLease.bind(original),
      readRange: async (...args: Parameters<typeof original.readRange>) => {
        const result = await original.readRange(...args);
        current = false;
        return result;
      },
    },
  };
  await expect(importLeasedWav(other.local, revoke)).rejects.toThrow('authorization-revoked');
  expect(other.local.session.content).toEqual(createAudioDocument());
});
