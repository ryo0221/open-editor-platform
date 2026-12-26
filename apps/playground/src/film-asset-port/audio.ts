import { canonicalEqual, clone, contentHash } from '@editor-platform/artifact-core';
import { command, transaction, type EditorSession } from '@editor-platform/editor-core';
import {
  createAssetRangeReader,
  type AssetPort,
  type LeaseRequest,
} from '@editor-platform/editor-host/asset-port';
import {
  applyAudioCommand,
  assertAudioDocument,
  createAudioDocument,
  importAudioWav,
  waveformColumns,
  type AudioCommand,
  type AudioDocument,
  type AudioSourceRange,
} from '@editor-platform/video-core/audio';

interface LocalHost {
  session: EditorSession<AudioDocument>;
  /** Trusted Host checks the active artifact, access, and local-only editing at commit. */
  mayEdit: () => boolean;
}

/** The existing session owns both the transaction and history. No remote operations here. */
export function editAudio(host: LocalHost, edits: readonly AudioCommand[]) {
  if (!edits.length) throw Error('empty-edit');
  const ops = edits.map((edit) => {
    const op = clone(edit);
    return command<AudioDocument>('audio.' + op.type, op.type, (doc) => {
      const next = applyAudioCommand(doc, op);
      assertAudioDocument(next);
      return next;
    });
  });
  if (!host.mayEdit()) throw Error('access-denied');
  host.session.execute(transaction('Audio', ops));
}

interface WavLoan {
  port: AssetPort;
  request: LeaseRequest;
  signal: AbortSignal;
  maxBufferedBytes: number;
  /** Check the run, ownership of the fixed asset, and the current read permission. */
  isCurrent: (request: LeaseRequest) => boolean;
}

/** Single-read WAV profile. Never widen a range grant or retain the borrowed bytes or PCM. */
async function withWav<T, R>(
  loan: WavLoan,
  use: (decoded: ReturnType<typeof importAudioWav>) => T,
  commit: (value: T) => R,
) {
  const request = clone(loan.request);
  const { asset, range } = request;
  const { maxBufferedBytes, signal } = loan;
  function check() {
    signal.throwIfAborted();
    if (!loan.isCurrent(clone(request))) throw Error('authorization-revoked');
  }
  check();
  if (
    asset.mediaType !== 'audio/wav' ||
    asset.source.range ||
    range.start !== 0 ||
    range.endExclusive !== asset.byteLength ||
    asset.byteLength > maxBufferedBytes
  )
    throw Error('whole-wav-required');
  // Same name, size or PCM format does not establish identity across versions.
  const id = await contentHash(asset);
  check();
  let result: { value: T } | undefined;
  const reader = createAssetRangeReader(loan.port, {
    maxBufferedBytes,
    discard: () => {
      result = undefined;
    },
  });
  try {
    const opened = await reader.open(request, signal);
    if (opened.status === 'rejected') throw Error(opened.code);
    const lease = opened.lease;
    if (asset.byteLength > lease.maxReadBytes) throw Error('whole-wav-required');
    const consumed = await reader.consume(lease, range, signal, (bytes, active) => {
      active.throwIfAborted();
      result = { value: use(importAudioWav(createAudioDocument(), id, bytes)) };
    });
    if (consumed.status !== 'consumed')
      throw Error(consumed.status === 'rejected' ? consumed.code : 'busy');
    check();
    if (Date.now() >= lease.expiresAt || !result) throw Error('lease-expired');
    return commit(result.value);
  } finally {
    reader.close();
  }
}

/** A late read may not edit a different draft. Only native metadata enters the session. */
export async function importLeasedWav(host: LocalHost, loan: WavLoan) {
  if (!host.mayEdit()) throw Error('access-denied');
  const session = host.session;
  const revision = session.revision;
  return withWav(
    loan,
    ({ document }) => document.sources[0]!,
    (next) => {
      if (!host.mayEdit()) throw Error('access-denied');
      if (session !== host.session || !canonicalEqual(revision, session.revision))
        throw Error('stale-draft');
      session.execute(
        command<AudioDocument>('audio.source.add', 'Import WAV', (doc) => {
          const after = { ...doc, sources: [...doc.sources, next] };
          assertAudioDocument(after);
          return after;
        }),
      );
      return next.id;
    },
  );
}

export function leasedWaveform(
  doc: AudioDocument,
  sourceId: string,
  loan: WavLoan,
  range: AudioSourceRange,
  width: number,
) {
  assertAudioDocument(doc);
  const source = doc.sources.find((s) => s.id === sourceId);
  if (!source) throw Error('unknown-source');
  const selected = clone(range);
  return withWav(
    loan,
    ({ document, pcm }) => {
      if (!canonicalEqual(source, document.sources[0])) throw Error('source-mismatch');
      return waveformColumns(pcm, selected, width);
    },
    (columns) => columns,
  );
}
