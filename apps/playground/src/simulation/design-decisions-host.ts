import { useEffect, useMemo, useRef, useState } from 'react';
import type { CadDocument } from '@editor-platform/cad-core';
import {
  decisionGates,
  recordAdoption,
  recordRejection,
  type DesignRecord,
  type ResolvedDesignInputs,
} from '@editor-platform/simulation-core';
import {
  decisionReasonText,
  type DesignDecisionPorts,
} from '@editor-platform/simulation/design-compare';
import { proposals } from '../cad/study-proposal';
import { designAdoptionProposal, pendingAdoptions, settleAdoption } from './design-adoption-host';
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

/**
 * The Host's side of the history's decisions on the saved record (#309). A re-evaluation is the
 * design run's own entry with `mode: 'reevaluate'`: it appends a new evaluation and never writes
 * over one. A rejection is one more decision, saved through the Host's one way of saving. Every
 * step reads the record again right before it writes.
 */
export function useDesignDecisions(host: {
  /** The saved record and its inputs as they are now; nothing once they cannot be written. */
  read(): { record: DesignRecord; resolved: ResolvedDesignInputs } | undefined;
  save(record: DesignRecord): Promise<boolean>;
  /** Solves a candidate; left out while the analysis cannot run. */
  solve?: DesignRunPorts['solve'];
  /** The record's base CAD Artifact as stored now: the draft an adoption changes, its versions. */
  cad?: StoredArtifact;
  /** The analysis that keeps the record: what an applied adoption is remembered under. */
  analysisId: string;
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
  // An adoption applied in the CAD and not recorded yet: recorded once that content is saved as
  // a new version, forgotten once the draft is something else (Undo, another edit).
  const [, redraw] = useState(0);
  const settled = settleAdoption(pendingAdoptions.get(host.analysisId), host.cad);
  const savedVersion = settled.state === 'saved' ? settled.cadAfter.versionId : undefined;
  if (settled.state === 'gone') pendingAdoptions.delete(host.analysisId);
  const recording = useRef<string | undefined>(undefined);
  useEffect(() => {
    const pending = pendingAdoptions.get(host.analysisId);
    if (settled.state !== 'saved' || !pending || recording.current === savedVersion) return;
    recording.current = savedVersion;
    const at = now.current.read();
    void (async () => {
      try {
        if (!at) throw Error('read-only');
        const next = recordAdoption(at.record, {
          generationId: pending.generationId,
          evaluationId: pending.evaluationId,
          cadAfter: settled.cadAfter,
          actor: null,
          at: new Date().toISOString(),
        });
        if (!(await now.current.save(next))) throw Error('not-saved');
        pendingAdoptions.delete(host.analysisId);
        setNotice({
          ok: true,
          text: `${pending.generationId} の採用を記録しました（CADの版 ${settled.cadAfter.versionId}）。`,
        });
      } catch {
        // Kept as applied and unsaved: nothing is recorded that could not be written.
        recording.current = undefined;
        setNotice({ ok: false, text: '採用の記録を保存できませんでした。' });
      }
      redraw((n) => n + 1);
    })();
  }, [savedVersion, host.analysisId]);
  const pending =
    settled.state === 'pending' || settled.state === 'saved'
      ? pendingAdoptions.get(host.analysisId)?.generationId
      : undefined;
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
            pending: pendingAdoptions.get(analysisId)?.generationId,
          },
          {
            read: () => now.current.read(),
            reasonText: decisionReasonText,
            applied: (applied) => pendingAdoptions.set(analysisId, applied),
            versions: () => (now.current.cad?.versions ?? []).map((v) => v.versionId),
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
                save: (record) => now.current.save(record),
                solve: (candidate, stop, say) => now.current.solve!(candidate, stop, say),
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
        return (await now.current.save(next)) ? { ok: true } : { ok: false, reason: 'not-saved' };
      },
    }),
    [draft, running, notice, available, pending],
  );
}
