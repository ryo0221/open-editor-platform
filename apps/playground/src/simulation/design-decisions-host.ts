import { useEffect, useMemo, useRef, useState } from 'react';
import type { CadDocument } from '@editor-platform/cad-core';
import {
  decisionGates,
  recordAdoption,
  recordRejection,
  type DesignRecord,
  type DesignVersion,
  type ResolvedDesignInputs,
} from '@editor-platform/simulation-core';
import {
  decisionReasonText,
  type DesignDecisionPorts,
} from '@editor-platform/simulation/design-compare';
import { proposals } from '../cad/study-proposal';
import {
  designAdoptionProposal,
  dropPendingAdoption,
  keepPendingAdoption,
  pendingAdoption,
  type PendingAdoption,
  settleAdoption,
} from './design-adoption-host';
import { storedDesignRecord } from './design-requirement';
import { designRunEndText, designStageLabels } from './design-run-panel';
import { runDesignGenerations, type DesignRunPorts } from './design-runner';
import type { StoredArtifact } from '../model';

/**
 * The adoptions of a record whose CAD version is really there: a saved version of the base CAD
 * Artifact with that id and content. Only these can be a basis (`adoptionBasis`).
 */
export function savedAdoptions(
  record: DesignRecord,
  cad: Pick<StoredArtifact, 'id' | 'versions'> | undefined,
): ResolvedDesignInputs['adopted'] {
  if (!cad || cad.id !== record.base.cad.artifactId) return [];
  return record.decisions.flatMap((d) =>
    d.action === 'adopted' &&
    cad.versions.some(
      (v) => v.versionId === d.cadAfter.versionId && v.contentHash === d.cadAfter.contentHash,
    )
      ? [
          {
            generationId: d.generationId,
            cadAfter: { ...d.cadAfter },
            contentHash: d.cadAfter.contentHash,
          },
        ]
      : [],
  );
}

/** The record holds the adoption that was saved as this CAD version. */
export const adoptionRecorded = (record: DesignRecord | undefined, cadAfter: DesignVersion) =>
  !!record?.decisions.some(
    (d) =>
      d.action === 'adopted' &&
      d.cadAfter.artifactId === cadAfter.artifactId &&
      d.cadAfter.versionId === cadAfter.versionId &&
      d.cadAfter.contentHash === cadAfter.contentHash,
  );
/**
 * Writes the adoption of a saved CAD version to the record, unless the storage already holds a
 * record with it. True only once a stored record holds it. The page's own record is not taken
 * for that: a write that failed leaves it holding what was never stored, so a record that
 * already shows the adoption is written once more rather than believed.
 */
export async function writeAdoption(
  pending: Pick<PendingAdoption, 'generationId' | 'evaluationId'>,
  cadAfter: DesignVersion,
  ports: {
    /** The record as the storage last confirmed it. */
    confirmed(): DesignRecord | undefined;
    /** The record as the page holds it now; nothing once it cannot be written. */
    read(): DesignRecord | undefined;
    save(record: DesignRecord, from: DesignRecord): Promise<boolean>;
    at(): string;
  },
): Promise<boolean> {
  if (adoptionRecorded(ports.confirmed(), cadAfter)) return true;
  // Read right before the write: the adoption is added to the record as it is now.
  const now = ports.read();
  if (!now) return false;
  const next = adoptionRecorded(now, cadAfter)
    ? now
    : recordAdoption(now, { ...pending, cadAfter, actor: null, at: ports.at() });
  return ports.save(next, now);
}
const recheckMs = 2000;
const retryMs = 6000;

/**
 * The Host's side of the history's decisions on the saved record (#309). A re-evaluation is the
 * design run's own entry with `mode: 'reevaluate'`: it appends a new evaluation and never writes
 * over one. A rejection is one more decision, saved through the Host's one way of saving. Every
 * step reads the record again right before it writes.
 */
export function useDesignDecisions(host: {
  /** The saved record and its inputs as they are now; nothing once they cannot be written. */
  read(): { record: DesignRecord; resolved: ResolvedDesignInputs } | undefined;
  save(record: DesignRecord, from: DesignRecord | undefined): Promise<boolean>;
  /** Solves a candidate; left out while the analysis cannot run. */
  solve?: DesignRunPorts['solve'];
  /** Receives a re-evaluation's solved run, for the Host to keep its fields. */
  solved?: DesignRunPorts['solved'];
  /** The record's base CAD Artifact as stored now: the draft an adoption changes, its versions. */
  cad?: StoredArtifact;
  /** The analysis that keeps the record: what an applied adoption is remembered under. */
  analysisId: string;
  /** An Artifact as the storage last confirmed it written: its versions are really saved. */
  written(id: string): StoredArtifact | undefined;
  /** Opens the CAD Artifact, where a proposed adoption is reviewed and applied. */
  openCad(id: string): void;
  /** Held while a run or a re-evaluation writes the record. */
  lock: { current: boolean };
}): DesignDecisionPorts {
  const [running, setRunning] = useState<{ generationId: string; note?: string }>();
  const [notice, setNotice] = useState<{ ok: boolean; text: string }>();
  const abort = useRef<AbortController | undefined>(undefined);
  const now = useRef(host);
  now.current = host;
  // Leaving the history stops the re-evaluation; its attempt ends as cancelled if it can be saved.
  useEffect(() => () => abort.current?.abort(), []);
  const available = !!host.solve;
  // An adoption applied in the CAD and not recorded yet: recorded once that content is a saved
  // version the storage confirmed, forgotten once the draft is something else (Undo, an edit).
  // While one waits it is looked at again every few seconds: a CAD write still queued becomes
  // confirmed, and a record that could not be saved is tried again.
  const [tick, setTick] = useState(0);
  const waiting = pendingAdoption(host.analysisId);
  const settled = settleAdoption(waiting, host.cad, host.cad && host.written(host.cad.id));
  const savedVersion = settled.state === 'saved' ? settled.cadAfter.versionId : undefined;
  const recording = useRef(false);
  const retryAt = useRef(0);
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(() => setTick((n) => n + 1), recheckMs);
    return () => clearInterval(timer);
  }, [!waiting]);
  useEffect(() => {
    if (settled.state === 'gone') {
      dropPendingAdoption(host.analysisId);
      return setTick((n) => n + 1);
    }
    if (settled.state !== 'saved' || !waiting || recording.current) return;
    if (Date.now() < retryAt.current) return;
    recording.current = true;
    void (async () => {
      try {
        const { analysisId, written } = now.current;
        const done = await writeAdoption(waiting, settled.cadAfter, {
          confirmed: () => storedDesignRecord(written(analysisId)),
          read: () => now.current.read()?.record,
          save: (record, from) => now.current.save(record, from),
          at: () => new Date().toISOString(),
        });
        if (!done) throw Error('not-saved');
        dropPendingAdoption(host.analysisId);
        setNotice({
          ok: true,
          text: `${waiting.generationId} の採用を記録しました（CADの版 ${settled.cadAfter.versionId}）。`,
        });
      } catch {
        // Kept as applied and unrecorded: nothing is recorded that could not be written, and
        // the write is tried again.
        retryAt.current = Date.now() + retryMs;
        setNotice({
          ok: false,
          text: '採用の記録を保存できませんでした。しばらくして、もう一度保存を試みます。',
        });
      } finally {
        recording.current = false;
        setTick((n) => n + 1);
      }
    })();
  }, [settled.state, savedVersion, host.analysisId, tick]);
  const pending =
    settled.state === 'pending' || settled.state === 'saved' ? waiting?.generationId : undefined;
  const draft = host.cad?.draft.content as CadDocument | undefined;
  return useMemo<DesignDecisionPorts>(
    () => ({
      cad: draft,
      running,
      notice,
      pending,
      adoptInCad: true,
      async adopt(opened) {
        const { cad, analysisId, openCad, lock } = now.current;
        const at = now.current.read();
        if (!at || !cad) return { ok: false, reason: at ? 'no-draft' : 'read-only' };
        const made = designAdoptionProposal(
          at,
          opened,
          {
            cad: cad.draft.content as CadDocument,
            running: lock.current ? opened.generationId : undefined,
            pending: pendingAdoption(analysisId)?.generationId,
          },
          {
            read: () => now.current.read(),
            reasonText: decisionReasonText,
            applied: (applied) => keepPendingAdoption(analysisId, applied),
            versions: () => {
              const { cad: live, written } = now.current;
              // Every version known at the apply, confirmed or still being written.
              return [
                ...new Set(
                  [...(live?.versions ?? []), ...((live && written(live.id))?.versions ?? [])].map(
                    (v) => v.versionId,
                  ),
                ),
              ];
            },
          },
        );
        if (!made.ok) return made;
        proposals.set(cad.id, made.proposal);
        openCad(cad.id);
        return { ok: true };
      },
      reevaluate: available
        ? (generationId) => {
            const { lock, solve } = now.current;
            if (!solve) return;
            if (lock.current)
              return setNotice({
                ok: false,
                text: '設計実行が動いています。終わってから再評価してください。',
              });
            lock.current = true;
            const controller = new AbortController();
            abort.current = controller;
            setNotice(undefined);
            setRunning({ generationId });
            void runDesignGenerations(
              {
                read: () => now.current.read(),
                save: (record, from) => now.current.save(record, from),
                solve: (candidate, stop, say) => now.current.solve!(candidate, stop, say),
                solved: (...run) => now.current.solved?.(...run),
                id: () => `E-${crypto.randomUUID()}`,
                now: () => new Date().toISOString(),
                progress: (p) =>
                  p &&
                  setRunning({
                    generationId: p.generationId,
                    note: designStageLabels[p.stage] + (p.level ? ` ${p.level}` : ''),
                  }),
              },
              {
                requestId: `reevaluate-${crypto.randomUUID()}`,
                mode: 'reevaluate',
                generationIds: [generationId],
              },
              controller.signal,
            )
              .then(
                (end) =>
                  setNotice({
                    ok: end.status === 'finished',
                    text:
                      end.status === 'finished'
                        ? `${generationId} の再評価が終わりました。`
                        : end.status === 'cancelled'
                          ? `${generationId} の再評価を取り消しました。前の評価はそのままです。`
                          : designRunEndText(end),
                  }),
                (e) =>
                  setNotice({
                    ok: false,
                    text: `失敗しました: ${e instanceof Error ? e.message : String(e)}`,
                  }),
              )
              .finally(() => {
                lock.current = false;
                abort.current = undefined;
                setRunning(undefined);
              });
          }
        : undefined,
      cancel: () => abort.current?.abort(),
      async reject(opened) {
        const at = now.current.read();
        if (!at) return { ok: false, reason: 'read-only' };
        // The generation may have been evaluated again since the button was drawn.
        const gate = decisionGates(at.record, at.resolved, opened.generationId, {
          running: now.current.lock.current ? opened.generationId : undefined,
        }).reject;
        if (!gate.ok) return gate;
        if (gate.evaluationId !== opened.evaluationId)
          return { ok: false, reason: 'evaluation-changed' };
        const next = recordRejection(at.record, {
          ...opened,
          actor: null,
          at: new Date().toISOString(),
        });
        return (await now.current.save(next, at.record))
          ? { ok: true }
          : { ok: false, reason: 'not-saved' };
      },
    }),
    [draft, running, notice, available, pending],
  );
}
