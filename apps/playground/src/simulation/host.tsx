import { encodeBytes } from '../cad/resources';
import {stepSource,solveStep,solveAssembly,stepConditions} from './step-study';
import {GradedPanel} from './graded-panel';
import {importedAnalysisFaces} from './import-faces';
import { decodeBytes } from '../cad/resources';
import {OptimizationPanel} from './optimization-panel';
import {DesignRequirementPanel} from './design-requirement-panel';
import {DesignTabs} from './design-tabs';
import {DesignRunPanel,designSolvePort} from './design-run-panel';
import {designVolumes} from './design-runner';
import {designFieldStore} from './design-fields';
import {saveDesignRecord,updateDesignRecord,storedDesignRecord, designAnalysisVersion} from './design-requirement';
import {StoredDesignHistory} from './design-history-stored';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { cadContentHash, type CadDocument } from '@editor-platform/cad-core';
import type { CadMesh } from '@editor-platform/cad-kernel-occt';
import {analysisKernel,sourceKernelPort} from './source-kernel';
import type {
  EditorInputBoundary,
  EditorInputs,
} from '@editor-platform/editor-core';
import {
  simulationContentHash,
  simulationEditorCommand,
  type DesignRecord,
  type SimulationDocument,
  type SimulationOperation,
} from '@editor-platform/simulation-core';
import {
  aeroAtYaw,
  simulationSolverBuild,
  type SimulationRunner,
  type StudyRunMessage,
  type StudyRunRequest,
} from '@editor-platform/simulation';
import { SimulationSurface, type SimulationShape } from '@editor-platform/simulation/surface';
import StudyWorker from '@editor-platform/simulation/run-worker?worker';
import mesher from 'virtual:fem-mesher-build';
import { useDesignAiOptions } from './design-ai-options';
import computeHost from 'virtual:simulation-compute-host';
import '@editor-platform/simulation/style.css';
import type { StoredArtifact } from '../model';
import {
  localSimulationSource, simulationSourceOf, simulationVersionChoices, stageSimulationSource,
} from './source';
import type { EditorDraftPort } from '../kinds/editor-draft-port';

/**
 * R3e-4b: the analysed version evaluated once by its own kernel Worker, for the body's display
 * mesh (its faces are picked for loads and constraints). The kept content never changes for one
 * hash, so a new evaluation runs only when the analysed version does.
 */
function useSourceShape(
  content: CadDocument | undefined,
  bodyId: string,
  featureId: string | undefined,
  assets: Map<string,Uint8Array>,
): SimulationShape | undefined {
  const hash = content ? cadContentHash(content) : undefined;
  const [shape, setShape] = useState<{ key: string; shape: SimulationShape }>();
  const key = `${hash}/${bodyId}`;
  useEffect(() => {
    // Undo can return to this key before the next evaluation completes.
    // The previous measurement callback owns a disposed worker.
    setShape(undefined);
    if (!content || !hash || !featureId) return;
    const resolved = analysisKernel(content);
    if ('code' in resolved) {
      setShape({ key, shape: { status: 'failed', message: resolved.code } });
      return;
    }
    let meshes: CadMesh[] = [];
    let live = true;
    let distanceRuns = 0;
    const port = sourceKernelPort({
      build: resolved.build,
      assets: hash=>assets.get(hash),
      onMeshes: (h, m) => {
        if (h === hash) meshes = m.map(item=>({...item,topology:importedAnalysisFaces(content,item.bodyId,item.topology)}));
      },
    });
    port
      .evaluate({
        requestId: `simulation-source-${hash}`,
        generation: 1,
        baseHash: '',
        candidateHash: hash,
        document: content,
      })
      .then((evaluation) => {
        if (!live) return;
        // A failed body's shape before its failure (U4) is not the analysed shape.
        const meshOf = (id: string) =>
          meshes.find((m) => m.bodyId === id && !m.beforeFailure && !m.lod);
        const mesh = meshOf(bodyId);
        // R3j-6a: the version's other bodies, which may be analysed with it.
        const others = content.bodies.flatMap((b) => {
          // Only active bodies are analysed (`checkSimulationSource`), as the source picker offers;
          // CR5e: a sheet as a shell on itself.
          if (b.id === bodyId || !b.resultFeatureId || b.state !== 'active') return [];
          const m = meshOf(b.id);
          return [
            {
              bodyId: b.id,
              name: b.name,
              featureId: b.resultFeatureId,
              ...(m ? { mesh: m } : {}),
              ...(b.appearance ? { color: b.appearance.color } : {}),
              ...(b.kind === 'sheet' ? { sheet: true } : {}),
            },
          ];
        });
        // CR5b: the version's spot weld rows, with the points the kernel placed.
        const placed = new Map(
          (evaluation.status === 'ok' ? (evaluation.spotWelds ?? []) : []).map((r) => [r.id, r]),
        );
        type WeldRow = NonNullable<Extract<SimulationShape, { status: 'ok' }>['spotWelds']>[number];
        const spotWelds = (content.spotWelds ?? []).map((w): WeldRow => {
          const r = placed.get(w.id);
          return {
            id: w.id,
            name: w.name,
            flanges: [
              { bodyId: w.flanges[0].bodyId, face: w.flanges[0].face },
              { bodyId: w.flanges[1].bodyId, face: w.flanges[1].face },
            ],
            maxGapMm: w.maxGapMm,
            ...(r?.status === 'ok'
              ? { points: r.points.length / 3 }
              : { error: r?.status === 'error' ? r.code : 'not placed' }),
          };
        });
        // CR0c: the analysed body drawn in its CAD colour (its paint) while setting up.
        const color = content.bodies.find((b) => b.id === bodyId)?.appearance?.color;
        setShape({
          key,
          shape:
            mesh && evaluation.status === 'ok'
              ? {
                  status: 'ok',
                  mesh,
                  featureId,
                  ...(others.length ? { others } : {}),
                  ...(color ? { color } : {}),
                  ...(spotWelds.length ? { spotWelds } : {}),
                  ...(content.bodies.find((b) => b.id === bodyId)?.kind === 'sheet'
                    ? { sheet: true }
                    : {}),
                  // CR4a: bond candidates measured on the exact surfaces by the same Worker.
                  measure: async (queries) => {
                    const measured = await port.measureFaceDistances(
                      {
                        requestId: `simulation-distances-${hash}-${++distanceRuns}`,
                        generation: 1,
                        baseHash: '',
                        candidateHash: hash,
                        document: content,
                      },
                      queries,
                    );
                    if (!measured.faceDistances)
                      throw new Error(
                        measured.evaluation.status === 'ok'
                          ? 'face-distance-missing'
                          : measured.evaluation.code,
                      );
                    return measured.faceDistances;
                  },
                }
              : {
                  status: 'failed',
                  message: evaluation.status === 'ok' ? 'body-not-shown' : evaluation.code,
                },
        });
      })
      .catch((e: unknown) => {
        if (live)
          setShape({
            key,
            shape: { status: 'failed', message: e instanceof Error ? e.message : String(e) },
          });
      });
    return () => {
      live = false;
      port.dispose();
    };
    // `content` is fixed by `hash`.
  }, [key, featureId]);
  if (!content || !featureId) return undefined;
  return shape?.key === key ? shape.shape : { status: 'evaluating' };
}

/**
 * Playground binding for the structural analysis Surface (R3e-4a). Each edit is one session
 * command, prepared against the content it was made on and applied at once; the Host saves the
 * draft afterwards and owns Undo/Redo. The analysed CAD version is read from the record.
 */
export default function SimulationHost({
  openCad,
  written,
  session,
  shared,
  readOnly,
  inputs,
  record,
  records,
  persist,
  persistRecord,
}: {
  openCad(id:string):void;
  /** An Artifact as the storage last confirmed it written (its versions are really saved). */
  written(id:string):StoredArtifact|undefined;
  session: EditorDraftPort<SimulationDocument>;
  shared: boolean;
  readOnly: boolean;
  inputs: EditorInputs;
  record(): StoredArtifact | undefined;
  /** Every stored record: names the analysed CAD Artifact and version, when it is still here. */
  records(): StoredArtifact[];
  persist(content: SimulationDocument): void;
  /** Saves the whole record (a new source version is kept before the edit names it). */
  persistRecord(record: StoredArtifact): Promise<boolean>;
}) {
  // Re-read on every session revision (Host Undo/Redo, restore).
  const [, setTick] = useState(0);
  const doc = session.content;
  const library = records();
  const cad = library.find((r) => r.id === doc.source.artifactId);
  const current = record();
  const source = doc.source;
  const sources = current?.simulationSources;
  const currentId = current?.id;
  const kept = useMemo(() => {
    const record = currentId ? { id: currentId, simulationSources: sources } : undefined;
    return shared ? localSimulationSource(source, record, library) : simulationSourceOf(record, { source });
  }, [source, currentId, sources, shared, library]);
  const body = kept?.bodies.find((b) => b.id === doc.source.bodyId);
  const at = cad?.versions.findIndex((v) => v.versionId === doc.source.versionId) ?? -1;
  // The CAD Artifact may since be renamed, changed or deleted: the kept version still evaluates.
  const assets = useMemo(()=>new Map((current?.cadResources??[]).filter(r=>kept?.assets.some(a=>a.sha256===r.sha256)).map(r=>[r.sha256,decodeBytes(r.bytes)])),[kept,current?.cadResources]);
  // #306: the volumes this Host's kernel measured for the design generations, kept for the page.
  const designVolumesKept = useMemo(()=>designVolumes(),[current?.id]);
  const designBody = useRef(doc.source.bodyId);
  designBody.current = doc.source.bodyId;
  const designFieldsKept = useMemo(()=>designFieldStore(()=>designBody.current,4,current?.id),[current?.id]);
  // #309: a design run and a re-evaluation from the history write the same record, one at a time.
  const designRequest = useRef<StudyRunRequest|undefined>(undefined);
  const designLock = useRef(false);
  const designLockPort = useMemo(()=>({get current(){return designLock.current},set current(v:boolean){designLock.current=v}}),[]);
  const [volumesTick,setVolumesTick] = useState(0);
  // #310: a record read from a file replaces the requirement too; its form starts again from it.
  const [designImports,setDesignImports] = useState(0);
  // U1: the Host's AI service, asked once; both design panels take their AI way from it.
  const designAi = useDesignAiOptions();
  const assetOf = useCallback((sha256:string)=>assets.get(sha256),[assets]);
  const shape = useSourceShape(kept, doc.source.bodyId, body?.resultFeatureId,assets);
  const cadName = cad && at >= 0 ? `${cad.name} · v${at + 1}` : 'A saved 3D CAD version';
  // A number field being typed in is pending at the Host's boundaries (save, export, switch).
  // Stable, as re-registering a dirty boundary changes the Host snapshot.
  const registerInput = useCallback(
    (boundary: EditorInputBoundary) => inputs.register(boundary),
    [inputs],
  );
  // Read at the commit, so an edit that resumes after an await sees the current permission.
  const readOnlyNow = useRef(readOnly);
  readOnlyNow.current = readOnly;
  const apply = (op: SimulationOperation | SimulationOperation[]) => {
    try {
      const base = session.content;
      session.execute(
        simulationEditorCommand(op, {
          expectedHash: simulationContentHash(base),
          canEdit: () => !readOnlyNow.current,
        }),
      );
      persist(session.content);
      setTick((n) => n + 1);
      return undefined;
    } catch (e) {
      return e instanceof Error ? e.message : String(e);
    }
  };
  // R3e-5b: the other saved versions of the analysed CAD Artifact with the same body.
  const versionChoices = cad ? simulationVersionChoices([cad], doc) : [];
  const versions = versionChoices.map((c) => ({
    versionId: c.versionId,
    label: `v${cad!.versions.findIndex((v) => v.versionId === c.versionId) + 1}`,
  }));
  const switchVersion = async (versionId: string) => {
    const choice = versionChoices.find((c) => c.versionId === versionId);
    const latest = record();
    if (shared || !choice || !latest) return 'The version is no longer available.';
    if (readOnlyNow.current) return 'The analysis is read only.';
    const changed = cadContentHash(choice.content) !== doc.source.contentHash;
    const resetBonds = changed ? doc.bonds ?? [] : [];
    if (resetBonds.length && !window.confirm(
      'Changing geometry clears the current bonds. Find and confirm the matching faces again before solving. Continue?',
    )) return;
    const before = simulationContentHash(doc);
    // Kept first, so the edit that names it is never saved without it.
    if (!(await persistRecord(stageSimulationSource(latest, choice.content,choice.cadResources))))
      return 'The version could not be kept with the analysis.';
    if (simulationContentHash(session.content) !== before)
      return 'The analysis changed while switching versions. Please try again.';
    // CR5e (Codex on #977): a thickness stays only on a body still a sheet in the version.
    const stale = (doc.sheets ?? []).filter(
      (t) => choice.content.bodies.find((b) => b.id === t.bodyId)?.kind !== 'sheet',
    );
    return apply([
      ...resetBonds.map(({ id }) => ({ type: 'removeBond' as const, id })),
      {
        type: 'setSource',
        source: {
          artifactId: choice.artifactId,
          versionId: choice.versionId,
          contentHash: cadContentHash(choice.content),
          bodyId: choice.bodyId,
        },
        resultFeatureId: choice.content.bodies.find((b) => b.id === choice.bodyId)?.resultFeatureId,
        // R3j-2: each other analysed body's targets are renamed to its own result feature.
        bodyResultFeatureIds: (doc.bodies ?? []).flatMap((b) => {
          const featureId = choice.content.bodies.find((c) => c.id === b.bodyId)?.resultFeatureId;
          return featureId ? [{ bodyId: b.bodyId, featureId }] : [];
        }),
      },
      ...stale.map((t) => ({
        type: 'setSheetThickness' as const,
        bodyId: t.bodyId,
        thicknessMm: null,
      })),
    ]);
  };
  // R3e-4c: each run is its own Worker with the kernel and Netgen builds; cancel terminates it.
  // R3f-3: a Host run asks the Worker to cancel the Host job first, then terminates it.
  const kernel = kept ? analysisKernel(kept) : { code: 'source-not-kept' };
  const primary=!shared&&kept?stepSource(kept,doc.source.bodyId,assets):undefined;
  const parts=(doc.bodies??[]).map(b=>primary&&kept?stepSource(kept,b.bodyId,assets):undefined);
  const step=primary&&parts.every(p=>p!==undefined)?{...primary,parts}:undefined;
  const runner: SimulationRunner = {
    assembly:step?(id,data,signal)=>solveAssembly(step,doc,id,data,signal):undefined,
    wallCheck: step
      ? async (part, data, signal) => {
          const source = part === 0 ? step : step.parts[part - 1];
          if (!source) throw Error('Missing STEP');
          const response = await fetch('/__cad-wall', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ...data, hash: source.hash, bytes: encodeBytes(source.bytes) }),
            signal,
          });
          if (!response.ok) throw Error('Wall study unavailable');
          const result = await response.json();
          if (result.stepHash !== source.hash) throw Error('STEP mismatch');
          return { ...result, bodyId: part === 0 ? doc.source.bodyId : doc.bodies?.[part - 1]?.bodyId };
        }
      : undefined,
    stepConditions:step&&!parts.length?(id,before)=>stepConditions(step,doc,id,before):undefined,
    cadControl:step?async(path,data,signal)=>{
      const response=await fetch(path==='step'?'/__step-study':'/__cad-'+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data),signal});
      if(!response.ok)throw Error('CAD control unavailable')
      return response.json()
    }:undefined,
    stepSolve:step?(id,progress,signal,compare,refineFixedRim,sweepX,collar)=>solveStep(step,doc,id,progress,signal,compare,refineFixedRim,sweepX,collar):undefined,
    supportsIndependent: true,
    unavailable: !kept
      ? 'the analysed version is not kept'
      : 'code' in kernel
        ? `the CAD kernel build is not available (${kernel.code})`
        : !mesher
          ? 'the mesher (Netgen) build is not part of this build'
          : shape?.status !== 'ok'
            ? shape?.status === 'failed'
              ? 'the analysed part could not be evaluated'
              : 'the analysed part is still being evaluated'
            : undefined,
    builds:
      'code' in kernel || !mesher
        ? undefined
        : {
            kernel: kernel.build.buildHash,
            mesher: mesher.buildHash,
            solver: simulationSolverBuild,
          },
    host: !shared && computeHost
      ? {
          label: computeHost.label,
          destination: computeHost.destination,
          limits: computeHost.limits,
          ...(computeHost.aero ? { aero: computeHost.aero } : {}),
          ...(computeHost.crash ? { crash: computeHost.crash } : {}),
          builds:
            'code' in kernel || !mesher
              ? undefined
              : {
                  kernel: kernel.build.buildHash,
                  mesher: mesher.buildHash,
                  solver: computeHost.solverBuild,
                },
        }
      : undefined,
    run(studyId, onProgress, options) {
      const worker = new StudyWorker();
      let settle: { ok(r: StudyRunMessage & { type: 'done' }): void; fail(e: Error): void };
      const result = new Promise<(StudyRunMessage & { type: 'done' })['run']>((ok, fail) => {
        settle = { ok: (m) => ok(m.run), fail };
      });
      worker.onmessage = (e: MessageEvent<StudyRunMessage>) => {
        const m = e.data;
        if (m.type === 'progress') onProgress(m.progress);
        else {
          worker.terminate();
          if (m.type === 'done') settle.ok(m);
          else settle.fail(new Error(m.message));
        }
      };
      worker.onerror = (e) => {
        worker.terminate();
        settle.fail(new Error(e.message || 'worker-error'));
      };
      if ('code' in kernel || !mesher || !kept || shape?.status !== 'ok') {
        worker.terminate();
        return { result: Promise.reject(new Error('unavailable')), cancel: () => {} };
      }
      const request: StudyRunRequest = {
        independent:options?.independent,
        type: 'run',
        // VS4d: one run of a yaw sweep takes the study at that yaw.
        doc:
          options?.yawDeg === undefined
            ? session.content
            : aeroAtYaw(session.content, studyId, options.yawDeg),
        cad: kept, assets,
        cadContentHash: session.content.source.contentHash,
        studyId,
        table: shape.mesh.topology,
        // R3j-6a: each other analysed body's display table, as faces were picked on it.
        bodyTables: Object.fromEntries(
          (shape.others ?? []).flatMap((o) =>
            o.mesh && session.content.bodies?.some((b) => b.bodyId === o.bodyId)
              ? [[o.bodyId, o.mesh.topology]]
              : [],
          ),
        ),
        kernel: kernel.build,
        mesher: {
          ...mesher,
          moduleUrl: new URL(mesher.moduleUrl, location.href).href,
          wasmUrl: new URL(mesher.wasmUrl, location.href).href,
        },
        ...(!shared && options?.onHost && computeHost
          ? {
              compute: {
                ...computeHost,
                endpoint: new URL(computeHost.endpoint, location.href).href,
              },
            }
          : {}),
      };
      worker.postMessage(request);
      return {
        result,
        cancel: () => {
          if (!request.compute) return worker.terminate();
          // The Worker waits on the Host and reads this; it is stopped shortly after anyway.
          worker.postMessage({ type: 'cancel' });
          setTimeout(() => worker.terminate(), 2000);
        },
      };
    },
  };
  return (
    <SimulationSurface
      doc={doc}
      source={
        kept && body ? { label: `${cadName} · ${body.name}`, bodyName: body.name } : undefined
      }
      shape={shape}
      readOnly={readOnly}
      apply={apply}
      version={at >= 0 ? `v${at + 1}` : undefined}
      versions={readOnly || shared ? [] : versions}
      switchVersion={shared ? undefined : switchVersion}
      recordRuns={!shared}
      registerInput={registerInput}
      runner={runner}
      optimizationPanel={!shared&&!readOnly&&kept&&current&&cad&&at>=0?study=>{
       const hash=simulationContentHash(doc);
       const saved=[...current.versions].reverse().find(v=>v.contentHash===hash);
       return <><GradedPanel cad={kept} bodyId={doc.source.bodyId} />
        <OptimizationPanel key={[hash,study.id,saved?.versionId].join('/')} study={study} base={{cad:kept,analysis:doc,analysisId:current.id,analysisVersion:saved?.versionId??''}} openCad={openCad}
        unavailable={runner.unavailable} spawn={()=>new StudyWorker()} request={'code' in kernel||!mesher||shape?.status!=='ok'?undefined:{
         type:'run',doc,cad:kept,assets,cadContentHash:doc.source.contentHash,studyId:study.id,table:shape.mesh.topology,kernel:kernel.build,
         mesher:{...mesher,moduleUrl:new URL(mesher.moduleUrl,location.href).href,wasmUrl:new URL(mesher.wasmUrl,location.href).href}
        }}/></>;
      }:undefined}
      designPanel={!shared&&!readOnly&&kept&&current&&cad&&at>=0?study=>{
       const hash=simulationContentHash(doc);
       const design=storedDesignRecord(current);
       // The version the record names while it holds this content (designAnalysisVersion).
       const base={cad:kept,analysis:doc,analysisId:current.id,analysisVersion:designAnalysisVersion(current.versions,hash,current.id,design)};
       // The version is made asynchronously: the permission is read again right before the write.
       // The analysis' own run request: the design run and a re-evaluation solve through it.
       const designRun:StudyRunRequest|undefined='code' in kernel||!mesher||shape?.status!=='ok'?undefined:{
        type:'run',doc,cad:kept,assets,cadContentHash:doc.source.contentHash,studyId:study.id,table:shape.mesh.topology,kernel:kernel.build,
        mesher:{...mesher,moduleUrl:new URL(mesher.moduleUrl,location.href).href,wasmUrl:new URL(mesher.wasmUrl,location.href).href}
       };
       designRequest.current=designRun;
       // Every panel writes the design record through these two: a save names the record it was made from, an update is made on the record as it is.
       const designPorts={record,canEdit:()=>!readOnlyNow.current,persist:persistRecord};
       const saveDesign=(next:DesignRecord,from:DesignRecord|undefined)=>saveDesignRecord(designPorts,next,from);
       const updateDesign=(change:(latest:DesignRecord|undefined)=>DesignRecord|undefined)=>updateDesignRecord(designPorts,change);
       const loadDesign=()=>readOnlyNow.current?undefined:storedDesignRecord(record());
       // #304: one part of the design side at a time; #306 and the history add their tabs here.
       return <DesignTabs tabs={[{id:'requirement',label:'設計要求',content:()=>
        <DesignRequirementPanel key={['design',hash,study.id,designImports].join('/')} base={base} study={study} stored={design}
         load={loadDesign} save={saveDesign} update={updateDesign} extractors={designAi.extractors}/>},
        {id:'run',label:'設計実行',content:()=><DesignRunPanel base={base} stored={design} assets={assets}
         load={()=>readOnlyNow.current?undefined:storedDesignRecord(record())}
         save={saveDesign} volumes={designVolumesKept} onVolumes={()=>setVolumesTick(t=>t+1)} lock={designLockPort}
         kernel={'code' in kernel?undefined:kernel.build} unavailable={runner.unavailable} spawn={()=>new StudyWorker()}
         request={designRun} solved={designFieldsKept.keep} proposers={designAi.proposers}/>},
        {id:'history',label:'設計履歴',content:shown=><StoredDesignHistory artifact={current.designRecord} base={base}
         baseKey={[hash,doc.source.contentHash,study.id,base.analysisVersion||undefined,volumesTick].join('/')} assets={assetOf} volumes={designVolumesKept} shown={shown}
         cad={cad} load={()=>readOnlyNow.current?undefined:storedDesignRecord(record())} save={saveDesign} lock={designLockPort} analysisId={current.id} studyId={study.id} canWrite={()=>!readOnlyNow.current} onImported={()=>setDesignImports(n=>n+1)} openCad={openCad} written={written} fields={designFieldsKept}
         kernel={'code' in kernel?undefined:kernel.build} shapeAssets={assets} onVolumes={()=>setVolumesTick(t=>t+1)}
         solve={designRun?designSolvePort(()=>new StudyWorker(),()=>designRequest.current):undefined}/>}]}/>;
      }:undefined}
    />
  );
}
