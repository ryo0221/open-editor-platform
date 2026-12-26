import { runCheckNames } from '@editor-platform/simulation-core';
import { encodeArchive, readArchive, resultArchiveCap, resultStore } from './result-archive';
import { validStepSurface } from './step-surface';
import { useRef, useEffect, useState } from 'react';
import type { StudyRun } from './run';
import type { Allowables } from './independent';
export type StudyEntry = { binding: string; run: StudyRun; values: Allowables };
// One entry, at the path #364 already stores it under.
export const studyStoreOptions = {
  prefix: '/__local-step-archive',
  cap: resultArchiveCap,
  count: 1,
};
const store = resultStore(studyStoreOptions);
const key = '';
// The stored form is the shared one (`result-archive.ts`); the format of an entry is unchanged.
export const storedStudy = (entry: StudyEntry) => ({ version: 1, ...entry });
export const encodeStudy = (entry: StudyEntry) => encodeArchive(storedStudy(entry));
type Context = { inputHash: string; studyId: string };
const present = (v: unknown): v is string => typeof v === 'string' && !!v.trim();
function validStepLevel(level: StudyRun['levels'][number]) {
  const positive = (v: number) => Number.isFinite(v) && v > 0;
  const vector = (v: unknown, n: number) =>
    Array.isArray(v) && v.length === n && v.every(Number.isFinite);
  if (!level) return false;
  const { settings, checks, metrics, trace, boundaryAudit: a, nodes, elements } = level;
  return (
    Number.isSafeInteger(nodes) &&
    nodes > 0 &&
    Number.isSafeInteger(elements) &&
    elements > 0 &&
    settings &&
    positive(settings.size) &&
    positive(settings.minSize) &&
    positive(settings.grading) &&
    settings.order === 2 &&
    Array.isArray(settings.local) &&
    Array.isArray(checks) &&
    checks.every(
      (c) =>
        c &&
        runCheckNames.includes(c.name) &&
        typeof c.pass === 'boolean' &&
        typeof c.detail === 'string',
    ) &&
    runCheckNames.every((name) => checks.some((c) => c.name === name)) &&
    vector(trace, 7) &&
    present(a?.referenceHash) &&
    Number.isFinite(a?.deviation) &&
    vector(a?.principalPoint, 3) &&
    vector(a?.displacementPoint, 3) &&
    Number.isFinite(metrics?.['reaction-force']) &&
    Number.isFinite(metrics?.['max-von-mises']) &&
    Number.isFinite(metrics?.['max-displacement'])
  );
}
function validateStudy(entry: StudyEntry, context?: Context) {
  const r = entry.run;
  if (
    !present(entry.binding) ||
    !present(r?.displayInputHash) ||
    !present(r?.studyId) ||
    (context && (r.studyId !== context.studyId || r.displayInputHash !== context.inputHash))
  )
    throw Error('入力またはスタディ不一致');
  validateAllowables(entry.values);
  if (
    !/^STEP \S+/.test(r.builds?.kernel) ||
    !/^NGSolve \S+/.test(r.builds?.solver) ||
    !/^Gmsh \S+/.test(r.builds?.mesher)
  )
    throw Error('解析器版が不明');
  const trials = r.boundaryTrials ?? [];
  if (!Array.isArray(trials)) throw Error('比較データが不完全');
  const check = (a: StudyRun, required: boolean) => {
    if (
      a.studyId !== r.studyId ||
      a.displayInputHash !== r.displayInputHash ||
      a.builds?.kernel !== r.builds.kernel ||
      a.builds.solver !== r.builds.solver ||
      a.builds.mesher !== r.builds.mesher
    )
      throw Error('解析版またはスタディ不一致');
    const status = a.status;
    if (
      !status ||
      !['verified', 'reference', 'failed'].includes(status.status) ||
      !Array.isArray(status.reasons) ||
      !status.reasons.every((x) => typeof x === 'string') ||
      !status.changes ||
      typeof status.changes !== 'object' ||
      Array.isArray(status.changes) ||
      !Object.values(status.changes).every(Number.isFinite)
    )
      throw Error('解析状態が不完全');
    if (!Array.isArray(a.levels) || !a.levels.length || !a.levels.every(validStepLevel))
      throw Error('メッシュまたは解析結果が不完全');
    const mesh = a.levels.at(-1)!.boundaryAudit!.referenceHash;
    const f = a.displaySource;
    if (
      (required && !f) ||
      (f &&
        (!validStepSurface(f, mesh!) ||
          (f.sampling?.input !== undefined && f.sampling.input !== r.displayInputHash)))
    )
      throw Error('メッシュまたは場が不完全');
  };
  check(r, true);
  if (r.balancedTrial) check(r.balancedTrial, true);
  for (const t of trials) {
    if (t.run) check(t.run, !t.shear && t.limit === 0.3);
    else if (!present(t.error)) throw Error('比較データが不完全');
  }
}
export async function readStudy(response: Response, binding: string, context?: Context) {
  const entry = (await readArchive(response)) as StudyEntry & { version: number };
  if (entry.version !== 1) throw Error('未対応の保存版');
  if (entry.binding !== binding) throw Error('形状・解析条件が異なります');
  validateStudy(entry, context);
  return entry;
}
export function StudyArchive({
  binding,
  context,
  run,
  values,
  restore,
  other,
}: {
  binding: string;
  context: Context;
  run?: StudyRun;
  values: Allowables;
  restore: (a: StudyEntry) => void;
  /** This study as something solved from it keeps it, when nothing was saved here for it. */
  other?: () => Promise<Response | undefined>;
}) {
  const [status, set] = useState(''),
    [busy, wait] = useState(false);
  const seq = useRef(0);
  useEffect(
    () => () => {
      seq.current++;
    },
    [],
  );
  async function action(op: string) {
    const token = ++seq.current;
    wait(true);
    set('処理中');
    try {
      if (op === 'save' && run) {
        validateStudy({ binding, run, values }, context);
        await store.put(key, storedStudy({ binding, run, values }), {
          cancelled: () => token !== seq.current,
        });
      }
      if (op === 'delete') await store.remove();
      if (op === 'load') {
        const read = async (data?: Response) => {
          if (!data) throw Error('保存結果なし');
          return readStudy(data, binding, context);
        };
        const entry = await read(await store.match(key)).catch(async (e) => {
          const data = await other?.();
          if (!data) throw e;
          return read(data);
        });
        if (token !== seq.current) return;
        restore(entry);
      }
      if (token === seq.current)
        set(
          op === 'load'
            ? '保存結果を復元（再求解なし）'
            : op === 'delete'
              ? '削除済み'
              : '保存完了',
        );
    } catch (e) {
      if (token === seq.current) set((e as Error).message + ' · 再解析してください');
    } finally {
      if (token === seq.current) wait(false);
    }
  }
  return (
    <details>
      <summary>解析結果の保存・復元</summary>
      <p>
        このブラウザ内に1件・48
        MiBまで。保存で前の結果を置換します。復元時は保存時の強度条件を使用します。
      </p>
      <button type="button" disabled={busy || !run} onClick={() => action('save')}>
        解析結果を保存
      </button>
      <button type="button" disabled={busy} onClick={() => action('load')}>
        解析結果を復元
      </button>
      <button type="button" disabled={busy} onClick={() => action('delete')}>
        保存結果を削除
      </button>
      {busy && (
        <button
          type="button"
          onClick={() => {
            seq.current++;
            wait(false);
            set('中止');
          }}
        >
          読込中止
        </button>
      )}
      <p role="status">{status}</p>
    </details>
  );
}

export function validateAllowables(v: Allowables) {
  function validStrength(a: Omit<Allowables, 'required' | 'others'>) {
    return (
      a &&
      [a.yieldMPa, a.tensileMPa].every((x) => Number.isFinite(x) && x >= 0) &&
      typeof a.source === 'string' &&
      typeof a.conditions === 'string' &&
      typeof a.applicable === 'boolean' &&
      (a.cracked === undefined || typeof a.cracked === 'boolean')
    );
  }
  if (
    !validStrength(v) ||
    !Number.isFinite(v.required) ||
    v.required <= 0 ||
    (v.others !== undefined &&
      (!v.others ||
        typeof v.others !== 'object' ||
        Array.isArray(v.others) ||
        !Object.values(v.others).every(validStrength)))
  )
    throw Error('強度条件が不完全');
}
