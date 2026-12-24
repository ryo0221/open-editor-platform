import { useRef, useState } from 'react';
import type { Artifact } from '@editor-platform/artifact-core';
import {
  designRecordFileFits,
  designRecordFileLimit,
  readDesignRecordFile,
  writeDesignRecordFile,
  type DesignRecord,
} from '@editor-platform/simulation-core';
import { recordFileRefusalText, recordFileWords } from '@editor-platform/simulation/design-words';
import { downloadBlob } from '../download-blob';
import { pendingAdoption } from './design-adoption-host';

export type RecordFileResult =
  | { ok: true; generations: number }
  | { ok: false; reason: string; issues?: { path: string; code: string }[] };

/**
 * #310: reads a design record file into the record an analysis keeps. The file is data: it is
 * parsed, checked against this analysis and then saved through the Host's one save entry as the
 * next version (the versions before it stay). Nothing is written unless every check passes.
 */
export async function importDesignRecordFile(
  text: string,
  here: {
    analysisId: string;
    studyId: string;
    cadId: string;
    cadVersions: readonly { versionId: string; contentHash: string }[];
    /** The saved record as it is now; `undefined` result means read only. */
    load(): { record: DesignRecord | undefined } | undefined;
    save(record: DesignRecord): Promise<boolean>;
    busy(): boolean;
    pending(): boolean;
  },
): Promise<RecordFileResult> {
  const now = here.load();
  if (!now) return { ok: false, reason: 'read-only' };
  if (here.busy()) return { ok: false, reason: 'busy' };
  if (here.pending()) return { ok: false, reason: 'pending' };
  const read = readDesignRecordFile(text);
  if (!read.ok) return read;
  const misfit = designRecordFileFits(read.record, { ...here, stored: now.record });
  if (misfit) return { ok: false, reason: misfit };
  // A run that started while the file was read keeps the record: the import gives way.
  if (here.busy() || here.pending()) return { ok: false, reason: 'busy' };
  if (!(await here.save(read.record))) return { ok: false, reason: 'not-saved' };
  return { ok: true, generations: read.record.generations.length };
}

const own: Record<string, string> = {
  'read-only': recordFileWords.readOnly,
  busy: recordFileWords.busy,
  pending: recordFileWords.pending,
  'not-saved': recordFileWords.notSaved,
};
export const recordFileResultText = (result: RecordFileResult) =>
  result.ok
    ? recordFileWords.imported(result.generations)
    : `${recordFileWords.refused}${own[result.reason] ?? recordFileRefusalText(result.reason)}${
        result.issues?.length
          ? `（${result.issues
              .slice(0, 3)
              .map((i) => `${i.path}: ${i.code}`)
              .join('、')}${result.issues.length > 3 ? ' ほか' : ''}）`
          : ''
      }`;

/** The export and import of the stored design record, shown above the history. */
export function DesignRecordFile({
  artifact,
  record,
  analysisId,
  studyId,
  cadId,
  cadVersions,
  load,
  save,
  lock,
}: {
  artifact: Artifact<DesignRecord> | undefined;
  /** The stored record of this render, when it reads as one. */
  record: DesignRecord | undefined;
  analysisId: string;
  studyId: string;
  cadId: string;
  cadVersions: readonly { versionId: string; contentHash: string }[];
  /** The saved record as it is now; nothing once read only. */
  load(): { record: DesignRecord | undefined } | undefined;
  save(record: DesignRecord): Promise<boolean>;
  lock: { current: boolean };
}) {
  const [message, setMessage] = useState<{ text: string; ok: boolean }>();
  const [reading, setReading] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const version = artifact?.versions.at(-1);
  const write = () => {
    if (!record || !artifact || !version) return;
    const name = `design-record-${version.versionId}.json`;
    downloadBlob(
      name,
      new Blob(
        [writeDesignRecordFile(record, { artifactId: artifact.id, versionId: version.versionId })],
        { type: 'application/json' },
      ),
    );
    setMessage({ text: recordFileWords.exported(name), ok: true });
  };
  const read = async (file: File) => {
    setReading(true);
    try {
      const result: RecordFileResult =
        file.size > designRecordFileLimit
          ? { ok: false, reason: 'too-large' }
          : await importDesignRecordFile(await file.text(), {
              analysisId,
              studyId,
              cadId,
              cadVersions,
              load,
              save,
              busy: () => lock.current,
              pending: () => !!pendingAdoption(analysisId),
            });
      setMessage({ text: recordFileResultText(result), ok: result.ok });
    } catch {
      setMessage({ text: recordFileResultText({ ok: false, reason: 'not-saved' }), ok: false });
    } finally {
      setReading(false);
    }
  };
  return (
    <section className="simulation-design-record-file" aria-label={recordFileWords.region}>
      <div className="simulation-actions">
        <button type="button" disabled={!record} onClick={write}>
          {recordFileWords.export}
        </button>
        <button type="button" disabled={reading || !load()} onClick={() => input.current?.click()}>
          {recordFileWords.import}
        </button>
        <input
          ref={input}
          type="file"
          accept="application/json,.json"
          hidden
          aria-label={recordFileWords.import}
          onChange={(e) => {
            const file = e.currentTarget.files?.[0];
            // The same file can be chosen again after a refusal.
            e.currentTarget.value = '';
            if (file) void read(file);
          }}
        />
      </div>
      {!record && <p className="simulation-note">{recordFileWords.none}</p>}
      {message && (
        <p
          className="simulation-note"
          role={message.ok ? 'status' : 'alert'}
          data-record-file={message.ok ? 'ok' : 'refused'}
        >
          {message.text}
        </p>
      )}
    </section>
  );
}
