import {rememberRecheck,proposals,reviewOperation} from './study-proposal';
import { useCallback, useContext, useState, useEffect, useMemo, useRef } from 'react';
import { canonicalJson } from '@editor-platform/artifact-core';
import { CadSurface, cadInputState, createCadBinding } from '@editor-platform/cad';
import '@editor-platform/cad/style.css';
import { cadContentHash,type CadDocument,type CadSession } from '@editor-platform/cad-core';
import KernelWorker from '@editor-platform/cad-kernel-occt/worker?worker';
import type { EditorInputs, EditorSession } from '@editor-platform/editor-core';
import { EditorExportGuardContext } from '@editor-platform/editor-ui';
import { cadKernel, cadKernels, downloadBlob, type StoredArtifact } from '../model';
import { cadNativeCounter, type CadSizeReceipt } from './native-size';
import { createCadPartSource, createCadPartStore } from './parts';
import { createCadAssetStore } from './resources';
import type { EditorDraftPort } from '../kinds/editor-draft-port';

/**
 * Playground binding for the CAD Surface. Edits go through the controller (async prepare, one
 * session edit) and the Host persists the draft afterwards; Undo/Redo stay with the Host.
 */
export default function CadHost({
  artifact,
  session,
  localSession,
  shared,
  readOnly,
  inputs,
  persist,
  record,
  persistRecord,
  createRecord,
  records,
  openArtifact,
}: {
  artifact: StoredArtifact;
  session: EditorDraftPort<CadDocument>;
  localSession?: EditorSession<CadDocument>;
  shared: boolean;
  readOnly: boolean;
  inputs: EditorInputs;
  persist(content: CadDocument): void;
  /** The latest stored record, which holds the CAD asset bytes (D2). */
  record(): StoredArtifact | undefined;
  /** Saves a record; resolves false when local storage refused it. */
  persistRecord(record: StoredArtifact): Promise<boolean>;
  /** CR3e: stores a new record (a part made from a body); resolves false when refused. */
  createRecord?(record: StoredArtifact): Promise<boolean>;
  /** Every local record: the saved versions of other CAD Artifacts are the parts (R2b). */
  records(): StoredArtifact[];
  /** Opens another Artifact (a part, to edit it and save a new version). */
  openArtifact(id: string): void;
}) {
  const [proposal,setProposal]=useState(()=>proposals.get(artifact.id));
  const [message,setMessage]=useState('');
  const [applying,setApplying]=useState(false);
  function dismiss(){
    proposals.delete(artifact.id);setProposal(undefined);
  }
  async function accept(){
    if(!proposal||readOnly||shared||applying)return;
    setApplying(true);
    try{
      const pinned=(id:string,version:string,hash:string)=>records().find(r=>r.id===id)?.versions.some(v=>v.versionId===version&&v.contentHash===hash);
      if(!pinned(artifact.id,proposal.versionId,proposal.baseHash)||!pinned(proposal.analysisId,proposal.analysisVersion,proposal.analysisHash))throw Error('参照した保存版がありません。');
      if('step' in proposal){
        if(cadContentHash(session.content)!==proposal.baseHash)throw Error('CADの下書きが基準版から変更されています。');
        if(!await controller.prepareStepImport('rounded.step',proposal.step))throw Error('STEPの読み込みに失敗しました。');
        dismiss();
        return;
      }
      const refused=proposal.design?.check(session.content);
      if(refused)throw Error(refused);
      const op=reviewOperation(proposal,session.content);
      if(!await controller.run(op))throw Error('CADの検査に失敗しました。診断を確認してください。');
      proposal.design?.applied();
      if(proposal.recheck&&proposal.recheck.source.contentHash===proposal.resultHash)rememberRecheck(proposal.recheck);
      dismiss();
    }catch(e){setMessage((e as Error).message)}finally{setApplying(false)}
  }
  const access = useRef({ readOnly, generation: 0 });
  if (access.current.readOnly !== readOnly)
    access.current = { readOnly, generation: access.current.generation + 1 };
  const persistRef = useRef(persist);
  persistRef.current = persist;
  const applied = useRef<string | undefined>(undefined);
  const storage = useRef({ record, persistRecord, createRecord, records, openArtifact });
  storage.current = { record, persistRecord, createRecord, records, openArtifact };
  const binding = useMemo(() => {
    const assets = createCadAssetStore({
      record: () => storage.current.record(),
      persist: (r) => storage.current.persistRecord(r),
    });
    const boundSession: CadSession = localSession ?? {
      get content() { return session.content; },
      get revision() { return session.revision; },
      execute: (command) => session.execute(command),
      canUndo: false,
      canRedo: false,
      undo: () => { throw new Error('Shared history is managed by the Host'); },
      redo: () => { throw new Error('Shared history is managed by the Host'); },
    };
    return createCadBinding({
      session: boundSession,
      build: cadKernel,
      kernels: cadKernels,
      spawnWorker: () => new KernelWorker() as never,
      canEdit: () => !access.current.readOnly,
      permissionGeneration: () => access.current.generation,
      onApplied: (content) => {
        applied.current = canonicalJson(session.revision);
        persistRef.current(content);
      },
      // STEP originals and BRep live in the stored record and travel in its native file.
      assets: shared ? undefined : assets,
      // R2b: placed part versions are kept in the record too (closure), read from other records.
      parts: shared ? undefined : createCadPartStore({
        record: () => storage.current.record(),
        persist: (r) => storage.current.persistRecord(r),
        stageAssets: (staged) => assets.stage(staged),
      }),
      partSource: shared ? undefined : createCadPartSource({
        records: () => storage.current.records(),
        currentId: artifact.id,
        open: (id) => storage.current.openArtifact(id),
        create: async (part) => {
          const create = storage.current.createRecord;
          if (!create) throw new Error('make-part-unavailable');
          // The Host's own authority check, at the boundary that stores the new record.
          if (access.current.readOnly) throw new Error('permission-denied');
          if (!(await create(part))) throw new Error('（ブラウザへの保存に失敗しました）');
        },
      }),
      // Each edit must leave a native file the Playground can import again (CAD23). The latest
      // record already holds a version whose save is still being written.
      admission: {
        prepare: (candidate, hash) => cadNativeCounter.prepare(candidate, hash),
        admit: (receipt, candidate) => {
          const latest = storage.current.record();
          if (!latest) return 'native-size-unavailable';
          return cadNativeCounter.admit(receipt as CadSizeReceipt, candidate, latest) === undefined
            ? undefined
            : 'native-too-large';
        },
      },
    });
    // One binding per artifact: the Surface is keyed by it (kinds/host-kind.tsx).
  }, [session, localSession, shared]);
  const { controller } = binding;
  useEffect(() => () => binding.dispose(), [binding]);
  useEffect(() => controller.accessChanged(), [controller, readOnly]);
  // An edit still evaluating is pending work: export and switch boundaries refuse to capture the
  // draft until it is applied or rejected. A version save and a 3D file export keep the editor
  // open, so they capture the committed content and the edit applies afterwards (ST-28 #6,
  // CAD21). Staging assets refuses all of them.
  useEffect(() => {
    const stop = inputs.register({
      label: '3D CAD',
      read: () => cadInputState(controller, binding.assembly),
      prepare: () => {
        throw new Error(binding.pendingInput());
      },
      focus: () => {},
    });
    const unsubscribe = controller.subscribe(inputs.changed);
    const unsubscribeAssembly = binding.assembly.subscribe(inputs.changed);
    return () => {
      unsubscribe();
      unsubscribeAssembly();
      stop();
    };
  }, [binding, controller, inputs]);
  // Host Undo/Redo or restore changed the session: re-evaluate (own edits are already current).
  const revision = canonicalJson(session.revision);
  useEffect(() => {
    if (revision !== applied.current) void controller.sync();
  }, [controller, revision]);
  // Exports flush the same inputs as the Host's other exports. A file export keeps the editor open
  // and captures the confirmed content while an edit evaluates (CAD21).
  const checkConfirmed = useContext(EditorExportGuardContext);
  const guardExport = useCallback(
    (options?: { keepEditor?: boolean }) => {
      inputs.flush(options);
      checkConfirmed?.(options);
    },
    [inputs, checkConfirmed],
  );
  return (
    <EditorExportGuardContext.Provider value={guardExport}>
      {proposal&&!shared&&<aside aria-label="最適化候補" style={{padding:12,background:'var(--panel,white)',border:'1px solid var(--line,#aaa)'}}>
        <strong>最適化候補</strong> {proposal.label}
        <button type="button" disabled={readOnly||applying} onClick={()=>void accept()}>{'step' in proposal?'STEPを確認':'CADに採用'}</button>
        <button type="button" disabled={applying} onClick={dismiss}>却下</button>
        {message&&<p role="alert">{message}</p>}
      </aside>}
      <CadSurface
        controller={controller}
        assembly={binding.assembly}
        hostHistory
        name={artifact.name}
        onExportPng={(png, { background }) =>
          downloadBlob(`${artifact.name}${background ? '' : '-transparent'}.png`, png)
        }
        onExportCsv={(csv, { fileName }) => downloadBlob(fileName, csv)}
      />
    </EditorExportGuardContext.Provider>
  );
}
