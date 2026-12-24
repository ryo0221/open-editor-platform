import { mergeCadResources, type CadResource } from '../cad/resources';
import { savedRecheck } from '../cad/study-proposal';
/**
 * R3e-4: the CAD versions a structural analysis analyses (docs/cad/r3-analysis.md, Native model:
 * one solid body of one saved CAD version, fixed by version and content hash). The Playground
 * keeps each analysed version's content beside the record, by hash, as it keeps placed parts.
 */
import { cadContentHash, isCadDocument, type CadDocument } from '@editor-platform/cad-core';
import type { SimulationDocument } from '@editor-platform/simulation-core';
import { newSimulation as newSimulationOf } from '@editor-platform/simulation/kind';
import type { StoredArtifact } from '../model';
import type { CadPartRecord } from '../cad/parts';

/** STEP and BRep imports require a complete, verified resource closure. */
const importsGeometry = (content: CadDocument) =>
  content.assets.some((a) => a.kind === 'source-step' || a.kind === 'normalized-brep');

/** One analysable choice: a saved version of a 3D CAD Artifact and one solid body of it. */
export interface SimulationSourceChoice {
  artifactId: string;
  versionId: string;
  bodyId: string;
  /** For the picker: the Artifact's name, the version's place and the body's name. */
  label: string;
  cadResources?: CadResource[];
  recheck?: SimulationDocument;
  content: CadDocument;
}

/**
 * Every saved version of every 3D CAD Artifact with its active solid bodies, newest version first. Drafts
 * are never analysed (a version is fixed); assemblies are out of R3's scope (single part). A version
 * with assets is offered only with its complete pinned asset closure.
 */
export function simulationSourceChoices(
  records: readonly Pick<StoredArtifact, 'id' | 'kind' | 'name' | 'versions' | 'cadResources'>[],
): SimulationSourceChoice[] {
  const out: SimulationSourceChoice[] = [];
  for (const r of records) {
    if (r.kind !== 'cad') continue;
    // Newest version first.
    for (let i = r.versions.length - 1; i >= 0; i--) {
      const v = r.versions[i]!;
      const content = v.content;
      if (!isCadDocument(content) || content.parts?.length) continue;
      const resources =
        content.assets.length > 0
          ? r.cadResources?.filter((res) =>
              content.assets.some((a) => a.sha256 === res.sha256 && a.kind === res.kind),
            )
          : undefined;
      if (
        content.assets.length > 0 &&
        !content.assets.every((a) =>
          resources?.some(
            (res) =>
              a.sha256 === res.sha256 && a.kind === res.kind && a.byteLength === res.byteLength,
          ),
        )
      )
        continue;
      const closure = resources ? { cadResources: resources } : {};
      // CR5e: a sheet too, analysed as a shell of the thickness the analysis gives it.
      const next = savedRecheck(r.id, cadContentHash(content));
      if (
        next &&
        next.source.artifactId === r.id &&
        (next.bodies ?? []).every((x) =>
          content.bodies.some((b) => b.id === x.bodyId && b.state === 'active'),
        ) &&
        content.bodies.some((b) => b.id === next.source.bodyId && b.state === 'active')
      )
        out.push({
          ...closure,
          artifactId: r.id,
          versionId: v.versionId,
          bodyId: next.source.bodyId,
          content,
          label:
            r.name +
            ' · v' +
            (i + 1) +
            ' · 再解析 ' +
            next.source.bodyId +
            '（荷重・拘束を引き継ぐ）',
          recheck: { ...structuredClone(next), source: { ...next.source, versionId: v.versionId } },
        });
      for (const body of content.bodies)
        if (body.state === 'active')
          out.push({
            ...closure,
            artifactId: r.id,
            versionId: v.versionId,
            bodyId: body.id,
            label: `${r.name} · v${i + 1} · ${body.name}${body.kind === 'sheet' ? ' (sheet)' : ''}`,
            content,
          });
    }
  }
  return out;
}

/**
 * R3e-5b (代表操作5): the other saved versions of the analysed CAD Artifact that still have the
 * analysed body as an active solid, newest first. Switching to one keeps every load, constraint
 * and setting; their targets are resolved again on the new version, never by nearness.
 */
export function simulationVersionChoices(
  records: readonly Pick<StoredArtifact, 'id' | 'kind' | 'name' | 'versions' | 'cadResources'>[],
  doc: SimulationDocument,
): SimulationSourceChoice[] {
  return simulationSourceChoices(records.filter((r) => r.id === doc.source.artifactId)).filter(
    (c) => !c.recheck && c.bodyId === doc.source.bodyId && c.versionId !== doc.source.versionId,
  );
}

/** The record with `content` kept as a source (by hash, once), before an edit names it. */
export function stageSimulationSource<
  T extends Pick<StoredArtifact, 'simulationSources' | 'cadResources'>,
>(record: T, content: CadDocument, cadResources?: CadResource[]): T {
  const contentHash = cadContentHash(content);
  const kept = record.simulationSources ?? [];
  if (kept.some((p) => p.contentHash === contentHash))
    return cadResources?.length
      ? { ...record, ...mergeCadResources({ cadResources }, record) }
      : record;
  return {
    ...record,
    ...mergeCadResources({ cadResources }, record),
    simulationSources: [...kept, { contentHash, content: structuredClone(content) }],
  };
}

/**
 * The record as exported: only the sources its draft and versions analyse. A version switched
 * away from stays kept locally (Undo may come back to it), like a CAD part no longer placed.
 */
export function portableSimulationRecord<
  T extends Pick<
    StoredArtifact,
    'kind' | 'draft' | 'versions' | 'simulationSources' | 'cadResources'
  >,
>(record: T): T {
  if (record.kind !== 'simulation' || !record.simulationSources) return record;
  const used = new Set(roots(record).map((d) => d.source.contentHash));
  const simulationSources = record.simulationSources.filter((p) => used.has(p.contentHash));
  return {
    ...record,
    ...(record.cadResources
      ? {
          cadResources: record.cadResources.filter((r) =>
            simulationSources.some((p) =>
              p.content.assets.some((a) => a.kind === r.kind && a.sha256 === r.sha256),
            ),
          ),
        }
      : {}),
    simulationSources,
  };
}

/** A new analysis of the choice: steel on the body, the default mesh, nothing loaded yet. */
/** A new analysis of the choice (the Structural analysis kind, KR4). */
export const newSimulation: (
  choice: Pick<SimulationSourceChoice, 'artifactId' | 'versionId' | 'bodyId' | 'content'>,
  name: string,
) => { doc: SimulationDocument; retained: CadPartRecord } = newSimulationOf;

const roots = (record: Pick<StoredArtifact, 'draft' | 'versions'>) =>
  [record.draft.content, ...record.versions.map((v) => v.content)] as SimulationDocument[];

/**
 * Native import and stored-record check: each retained version is valid CAD content kept under
 * its own hash, once, and every version the draft and versions analyse is kept. An import keeps
 * exactly those; a stored record may also keep versions switched away from (`stored`), which
 * the export leaves out (`portableSimulationRecord`).
 */
export function validateSimulationSources(
  record: Pick<StoredArtifact, 'draft' | 'versions' | 'simulationSources' | 'cadResources'>,
  { stored = false }: { stored?: boolean } = {},
) {
  const kept = record.simulationSources ?? [];
  if (!Array.isArray(kept)) throw new Error('Simulation sources');
  const hashes = new Set<string>();
  for (const p of kept) {
    if (
      !p ||
      typeof p !== 'object' ||
      Object.keys(p).sort().join() !== 'content,contentHash' ||
      typeof p.contentHash !== 'string'
    )
      throw new Error('Simulation source');
    if (hashes.has(p.contentHash)) throw new Error('Simulation source duplicated');
    hashes.add(p.contentHash);
    if (!isCadDocument(p.content)) throw new Error('Simulation source content');
    if (
      p.content.assets.length > 0 &&
      !p.content.assets.every((a) =>
        record.cadResources?.some(
          (r) => a.kind === r.kind && a.sha256 === r.sha256 && a.byteLength === r.byteLength,
        ),
      )
    )
      throw new Error('Simulation source assets');
    if (cadContentHash(p.content) !== p.contentHash)
      throw new Error('Simulation source hash mismatch');
  }
  const used = new Set(roots(record).map((d) => d.source.contentHash));
  for (const h of used) if (!hashes.has(h)) throw new Error('Simulation source missing');
  if (!stored && used.size !== hashes.size) throw new Error('Simulation source not referenced');
}

/** The retained CAD content a document analyses, if the record keeps it. */
export const simulationSourceOf = (
  record: Pick<StoredArtifact, 'simulationSources'> | undefined,
  doc: Pick<SimulationDocument, 'source'>,
) => record?.simulationSources?.find((p) => p.contentHash === doc.source.contentHash)?.content;

/** Shared drafts resolve their original CAD version from the participant's local library. */
export function localSimulationSource(
  pin: SimulationDocument['source'],
  record: Pick<StoredArtifact, 'id' | 'simulationSources'> | undefined,
  library: readonly StoredArtifact[],
): CadDocument | undefined {
  const saved = library
    .find((a) => a.id === pin.artifactId && a.kind === 'cad')
    ?.versions.find((v) => v.versionId === pin.versionId)?.content;
  const localDraft = library.find((a) => a.id === record?.id && a.kind === 'simulation');
  const kept =
    simulationSourceOf(record, { source: pin }) ?? simulationSourceOf(localDraft, { source: pin });
  const source = kept ?? saved;
  return isCadDocument(source) &&
    !importsGeometry(source) &&
    !source.parts.length &&
    cadContentHash(source) === pin.contentHash &&
    source.bodies.some((body) => body.id === pin.bodyId && body.state === 'active')
    ? source
    : undefined;
}

/** Resolves the source for each exported version and refuses an incomplete native file. */
export function sharedSimulationExport(record: StoredArtifact, library: readonly StoredArtifact[]) {
  const local = library.find((item) => item.id === record.id && item.kind === 'simulation');
  let exported = record;
  for (const doc of roots(record)) {
    const source = localSimulationSource(doc.source, record, library);
    if (!source) throw new Error('書き出しに必要な CAD の保存版がこの端末にありません。');
    const cad = library.find((item) => item.id === doc.source.artifactId && item.kind === 'cad');
    const resources = mergeCadResources(cad ?? {}, local ?? {}).cadResources?.filter((resource) =>
      source.assets.some(
        (asset) => asset.kind === resource.kind && asset.sha256 === resource.sha256,
      ),
    );
    exported = stageSimulationSource(exported, source, resources);
  }
  const portable = portableSimulationRecord(exported);
  validateSimulationSources(portable);
  return portable;
}

/**
 * A version save's record keeps every analysed CAD version either side holds: one staged by a
 * version switch while the save was capturing stays (the record only gains them).
 */
export function mergeSimulationSources(
  saved: Pick<StoredArtifact, 'simulationSources'>,
  latest: Pick<StoredArtifact, 'simulationSources'>,
): Pick<StoredArtifact, 'simulationSources'> {
  if (!saved.simulationSources && !latest.simulationSources) return {};
  const merged = [...(latest.simulationSources ?? [])];
  for (const p of saved.simulationSources ?? [])
    if (!merged.some((m) => m.contentHash === p.contentHash)) merged.push(p);
  return { simulationSources: merged };
}
