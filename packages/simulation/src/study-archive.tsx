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
export async function readStudy(response: Response, binding: string) {
  const length = Number(response.headers.get('x-size'));
  if (!(length > 0 && length <= cap)) throw Error('保存サイズ不正');
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.length !== length || (await digest(bytes)) !== response.headers.get('x-check'))
    throw Error('保存データ破損');
  const entry = JSON.parse(new TextDecoder().decode(bytes), (_, v) =>
    v?.array === 'Float64Array'
      ? Float64Array.from(v.data)
      : v?.array === 'Uint32Array'
        ? Uint32Array.from(v.data)
        : v,
  ) as Entry & { version: number };
  if (entry.version !== 1) throw Error('未対応の保存版');
  if (entry.binding !== binding) throw Error('形状・解析条件が異なります');
  const r = entry.run;
  if (
    !r.builds.kernel.startsWith('STEP ') ||
    !r.builds.solver.startsWith('NGSolve ') ||
    !r.displaySource
  )
    throw Error('解析器版または場が不明');
  for (const a of [r, r.balancedTrial, ...(r.boundaryTrials ?? []).map((t) => t.run)]) {
    const f = a?.displaySource;
    if (
      a &&
      f &&
      (a.displayInputHash !== r.displayInputHash ||
        a.studyId !== r.studyId ||
        a.builds.kernel !== r.builds.kernel ||
        a.builds.solver !== r.builds.solver ||
        a.builds.mesher !== r.builds.mesher ||
        f.sampling?.frameId !== a.levels.at(-1)?.boundaryAudit?.referenceHash)
    )
      throw Error('解析版またはメッシュ不一致');
  }
  return entry;
}
export function StudyArchive({
  binding,
  run,
  values,
  restore,
}: {
  binding: string;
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
        const data = await encodeStudy({ binding, run, values });
        if (token !== seq.current) return;
        await cache.put(key, data);
      }
      if (op === 'delete') await cache.delete(key);
      if (op === 'load') {
        const data = await cache.match(key);
        if (!data) throw Error('保存結果なし');
        const entry = await readStudy(data, binding);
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
