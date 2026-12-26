import {
  resultArchiveCap,
  resultStore,
  type ResultCache,
  type ResultSource,
  type ResultStore,
} from '@editor-platform/simulation';

/**
 * The fields of solved design evaluations, kept in the browser so that a generation is shown
 * again without being solved again (#373): after going to the CAD and back, and after a reload.
 * Storing, the limits, the digest, the cache and what makes way for a new entry are the shared
 * store of saved results (#384, `resultStore`): this is one use of it, with its own place. It
 * adds only what an entry of this kind is and what it must agree with before it is used.
 *
 * An entry is one evaluation's fields. It is used only for the evaluation id and the input hash
 * it was stored under, and only if every array fits the mesh it names; anything else is not
 * shown (never another evaluation's fields in its place). The newest few are kept, within the
 * size limit in total; the store drops older ones, and only ones of this use.
 */
export const designFieldPrefix = '/__design-fields/';
export const designFieldLimit = 4;
/** This use of the shared store; a test gives its own cache. */
export const designFieldArchive = (open?: () => Promise<ResultCache>) =>
  resultStore({ prefix: designFieldPrefix, cap: resultArchiveCap, count: designFieldLimit }, open);
const keyOf = (analysisId: string, evaluationId: string) =>
  `${encodeURIComponent(analysisId)}/${encodeURIComponent(evaluationId)}`;

export interface DesignFieldEntry {
  version: 1;
  kind: 'design-fields';
  analysisId: string;
  evaluationId: string;
  inputHash: string;
  fields: ResultSource;
}

const finite = (values: unknown): values is Float64Array =>
  values instanceof Float64Array && values.every(Number.isFinite);
const indices = (values: unknown, each: number, nodes: number): values is Uint32Array =>
  values instanceof Uint32Array && values.length % each === 0 && values.every((i) => i < nodes);
const text = (v: unknown): v is string => typeof v === 'string' && v.length > 0;

/**
 * The fields of a stored entry, as only this kind writes them: nodes, boundary triangles, tets,
 * a displacement and scalars, every one sized to the nodes. Anything else in it is not read.
 */
export function storedDesignFields(fields: unknown): ResultSource | undefined {
  if (!fields || typeof fields !== 'object') return undefined;
  const f = fields as Partial<ResultSource>;
  if (!text(f.origin) || !finite(f.nodes) || !f.nodes.length || f.nodes.length % 3)
    return undefined;
  const nodes = f.nodes.length / 3;
  if (!indices(f.triangles, 3, nodes) || !f.triangles.length || !indices(f.tets, 4, nodes))
    return undefined;
  if (
    f.displacement !== undefined &&
    !(finite(f.displacement) && f.displacement.length === nodes * 3)
  )
    return undefined;
  if (!Array.isArray(f.scalars) || !f.scalars.length) return undefined;
  const scalars = [];
  for (const s of f.scalars) {
    if (!s || !text(s.id) || !text(s.label) || typeof s.unit !== 'string') return undefined;
    if (!finite(s.values) || s.values.length !== nodes) return undefined;
    if (
      s.range !== undefined &&
      !(Array.isArray(s.range) && s.range.length === 2 && s.range.every(Number.isFinite))
    )
      return undefined;
    scalars.push({
      id: s.id,
      label: s.label,
      unit: s.unit,
      values: s.values,
      ...(s.range ? { range: [s.range[0], s.range[1]] as [number, number] } : {}),
    });
  }
  return {
    origin: f.origin,
    nodes: f.nodes,
    tets: f.tets,
    triangles: f.triangles,
    ...(f.displacement ? { displacement: f.displacement } : {}),
    scalars,
  };
}

/**
 * Stores one evaluation's fields; the store drops what is then over its limits. Fields this kind
 * cannot hold whole (a shell's sides, a mode's shape, a flow) are not stored: the evaluation is
 * then shown again only once it is evaluated again, as before.
 */
export async function saveDesignFields(
  store: ResultStore,
  entry: Omit<DesignFieldEntry, 'version' | 'kind'>,
  now = Date.now(),
): Promise<boolean> {
  const f = entry.fields;
  const plain = storedDesignFields(f);
  if (
    !plain ||
    f.twoSided ||
    f.sampling ||
    f.aero ||
    f.crash ||
    f.scalars.some((s) => s.displacement || s.hidden)
  )
    return false;
  const stored: DesignFieldEntry = { version: 1, kind: 'design-fields', ...entry, fields: plain };
  await store.put(keyOf(entry.analysisId, entry.evaluationId), stored, { now });
  return true;
}
/**
 * The stored fields of one evaluation, or nothing: no entry, a damaged one, one of another
 * evaluation or input, or one whose arrays do not fit. A wrong entry is removed.
 */
export async function readDesignFields(
  store: ResultStore,
  wanted: { analysisId: string; evaluationId: string; inputHash: string },
): Promise<ResultSource | undefined> {
  const key = keyOf(wanted.analysisId, wanted.evaluationId);
  let entry: Partial<DesignFieldEntry> | undefined;
  try {
    entry = (await store.read(key)) as Partial<DesignFieldEntry> | undefined;
    if (entry === undefined) return undefined;
  } catch {
    // Damaged: removed below, and treated as absent.
  }
  const fields =
    entry?.version === 1 &&
    entry.kind === 'design-fields' &&
    entry.analysisId === wanted.analysisId &&
    entry.evaluationId === wanted.evaluationId &&
    entry.inputHash === wanted.inputHash
      ? storedDesignFields(entry.fields)
      : undefined;
  if (fields) return fields;
  await store.remove(key);
  return undefined;
}
