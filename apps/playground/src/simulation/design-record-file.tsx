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
    /** The record the storage last confirmed written: what a retry is compared with. */
    confirmed(): DesignRecord | undefined;
    save(record: DesignRecord, from: DesignRecord | undefined): Promise<boolean>;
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
  // Compared with what the storage holds for certain: after a failed write the page still
  // shows the record it tried to write, and the same file must be writable again.
  const misfit = designRecordFileFits(read.record, { ...here, stored: here.confirmed() });
  if (misfit) return { ok: false, reason: misfit };
  // A run that started while the file was read keeps the record: the import gives way.
  if (here.busy() || here.pending()) return { ok: false, reason: 'busy' };
  // Written only over the record that was looked at: one that moved meanwhile stays.
  if (!(await here.save(read.record, now.record))) return { ok: false, reason: 'not-saved' };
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
  confirmed,
  save,
  lock,
  onImported,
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
  /** The record the storage last confirmed written. */
  confirmed(): DesignRecord | undefined;
  save(record: DesignRecord, from: DesignRecord | undefined): Promise<boolean>;
  lock: { current: boolean };
  /** A record was read in: panels holding a form of the old record start again from it. */
  onImported(): void;
}) {
  const [message, setMessage] = useState<{ text: string; ok: boolean }>();
  const [reading, setReading] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const version = artifact?.versions.at(-1);
  const write = () => {
    if (!record || !artifact || !version) return;
    const name = `design-record-${version.versionId}.json`;
    let text: string;
    try {
      text = writeDesignRecordFile(record, {
        artifactId: artifact.id,
        versionId: version.versionId,
      });
    } catch {
      // Larger than a file that could be read back: nothing is written out.
      return setMessage({ text: recordFileWords.tooLargeToExport, ok: false });
    }
    downloadBlob(name, new Blob([text], { type: 'application/json' }));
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
              confirmed,
              save,
              busy: () => lock.current,
              pending: () => !!pendingAdoption(analysisId),
            });
      setMessage({ text: recordFileResultText(result), ok: result.ok });
      if (result.ok) onImported();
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
