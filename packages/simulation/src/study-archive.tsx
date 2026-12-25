import { runCheckNames } from '@editor-platform/simulation-core';
import { validStepSurface } from './step-surface';
import { useRef, useEffect, useState } from 'react';
import type { StudyRun } from './run';
import type { Allowables } from './independent';
type Entry = { binding: string; run: StudyRun; values: Allowables };
const cap = 48 * 1024 * 1024;
const key = '/__local-step-archive';
const digest = async (bytes: Uint8Array<ArrayBuffer>) =>
  Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))).join('-');
export async function encodeStudy(entry: Entry) {
  const bytes = new TextEncoder().encode(
    JSON.stringify({ version: 1, ...entry }, (_, v) =>
      v instanceof Float64Array || v instanceof Uint32Array
        ? { array: v.constructor.name, data: Array.from(v) }
        : v,
    ),
  );
  if (bytes.length > cap) throw Error('保存上限48 MiBを超過');
  return new Response(bytes, {
    headers: { 'x-check': await digest(bytes), 'x-size': String(bytes.length) },
  });
}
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
function validateStudy(entry: Entry, context?: Context) {
  const r = entry.run;
  if (
    !present(entry.binding) ||
    !present(r?.displayInputHash) ||
    !present(r?.studyId) ||
    (context && (r.studyId !== context.studyId || r.displayInputHash !== context.inputHash))
  )
    throw Error('入力またはスタディ不一致');
  const v = entry.values;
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
  const length = Number(response.headers.get('x-size'));
  if (!(length > 0 && length <= cap)) throw Error('保存サイズ不正');
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.length !== length || (await digest(bytes)) !== response.headers.get('x-check'))
    throw Error('保存データ破損');
  const entry = JSON.parse(new TextDecoder().decode(bytes), (_, v) => {
    if (v?.array !== 'Float64Array' && v?.array !== 'Uint32Array') return v;
    if (!Array.isArray(v.data) || !v.data.every(Number.isFinite)) throw Error('保存配列が不正');
    if (v.array === 'Float64Array') return Float64Array.from(v.data);
    if (!v.data.every((x: number) => Number.isInteger(x) && x >= 0 && x <= 0xffffffff))
      throw Error('保存インデックスが不正');
    return Uint32Array.from(v.data);
  }) as Entry & { version: number };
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
}: {
  binding: string;
  context: Context;
  run?: StudyRun;
  values: Allowables;
  restore: (a: Entry) => void;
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
      const cache = await caches.open('cae-results-v1');
      if (op === 'save' && run) {
        validateStudy({ binding, run, values }, context);
        const data = await encodeStudy({ binding, run, values });
        if (token !== seq.current) return;
        await cache.put(key, data);
      }
      if (op === 'delete') await cache.delete(key);
      if (op === 'load') {
        const data = await cache.match(key);
        if (!data) throw Error('保存結果なし');
        const entry = await readStudy(data, binding, context);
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
