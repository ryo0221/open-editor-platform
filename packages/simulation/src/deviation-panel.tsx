import { useEffect, useMemo, useRef, useState } from 'react';
import {
  stepShapeHash,
  deviationNumber,
  readStepDeviation,
  type StepDeviation,
  type StepDirection,
} from '@editor-platform/simulation-core';
import type { SimulationRunner } from './run-panel';
import { stepFile } from './step-file';
import { HistoryView } from './history-view';
import type { Geometry } from './history-geometry';
import { deviationOverlay } from './step-deviation';

type Report = StepDeviation & { preview?: Record<'before' | 'after', Geometry | null> };
const directions = { forward: '変更前 → 変更後', reverse: '変更後 → 変更前' };
const verdict = { within: '適合', held: '判定保留', exceeds: '公差超過' };
const kind = { same: '同一', split: '分割', merge: '統合', missing: '欠落', ambiguous: '曖昧' };
const reasons: Record<string, string> = {
  'within tolerance': '両方向で公差内',
  'tolerance exceeded': '証人点で公差超過',
  'unverified protection': '保護面の対応未確定',
  'split budget': '分割上限',
  'tolerance inside interval': '公差をまたぐ区間',
  'mixed protection': '保護面と変更許可面が混在',
  'overlapping candidates': '候補が重複',
  'no matching face': '対応面なし',
  'unknown source face': '指定面なし',
  'incomplete coverage': '被覆不足',
  'changed trim': 'トリム変更',
  'opposite orientation': '向きが反転',
  'extends outside protection': '保護範囲外に拡張',
  'unverified trimmed correspondence': 'トリム対応未確定',
  'many-to-many': '多対多',
};
function summary(r: Report) {
  return verdict[r.status] + ' · ' + (reasons[r.reason] ?? r.reason);
}
function boxLines(box: number[][]) {
  const edges: number[][][] = [];
  for (let i = 0; i < 3; i++) {
    if (box[i][0] === box[i][1]) continue;
    for (const a of new Set(box[(i + 1) % 3]))
      for (const b of new Set(box[(i + 2) % 3])) {
        edges.push(box[i].map((x) => box.map((_, k) => (k === i ? x : k === (i + 1) % 3 ? a : b))));
      }
  }
  return edges;
}
function Faces({ r }: { r: Report }) {
  return (
    <>
      {r.regions?.matches.map((m) => (
        <div key={m.before.join(',')}>
          保護面 {m.before.join(',')} → {m.after.join(',') || 'なし'} · {kind[m.kind]}
          {m.reason && ' · ' + (reasons[m.reason] ?? m.reason)}
        </div>
      ))}
    </>
  );
}
function Evidence({ r, close }: { r: Report; close: () => void }) {
  const [key, set] = useState<StepDirection>('forward');
  const [overlay, setOverlay] = useState(false);
  const [cell, choose] = useState(0);
  const v = r[key]!;
  const layer = deviationOverlay(r, key)!;
  const domain = useMemo(
    () => [...r.preview!.before!.vertices, ...r.preview!.after!.vertices],
    [r],
  );
  const radius = useMemo(
    () =>
      Math.max(
        ...[0, 1, 2].map(
          (i) =>
            domain.reduce((a, p) => Math.max(a, p[i]), -Infinity) -
            domain.reduce((a, p) => Math.min(a, p[i]), Infinity),
        ),
      ) * 0.018,
    [domain],
  );
  const pending = layer.unresolved[cell];
  return (
    <HistoryView
      title="STEP面偏差"
      domain={domain}
      index={0}
      count={1}
      axis="偏差"
      seek={() => {}}
      close={close}
      frame={{
        surface: r.preview![v.source]!,
        partner: overlay ? r.preview![v.target]! : undefined,
        color: '#146889',
        title: summary(r),
        radius,
        note:
          directions[key] +
          ' · 出発面 ' +
          layer.face +
          ' · ' +
          (pending ? '未評価 面 ' + pending.face : '未評価セルなし'),
        value: '概算 ' + v.lowerMm + ' ～ ' + v.upperMm + ' mm',
        samples: {
          points: [layer.witness],
          values: [0],
          classes: [
            { label: '下界の証人', color: [0.88, 0.1, 0.02] },
            ...(pending
              ? [{ label: '未評価の外接箱', color: [0.55, 0.12, 0.85] as [number, number, number] }]
              : []),
          ],
          front: pending ? boxLines(pending.box) : [],
          lineClass: 1,
        },
      }}
      controls={
        <select
          aria-label="偏差方向"
          value={key}
          onChange={(e) => {
            set(e.target.value as StepDirection);
            choose(0);
          }}
        >
          {(['forward', 'reverse'] as const).map((k) => (
            <option key={k} value={k}>
              {k === 'forward' ? '前 → 後' : '後 → 前'}
            </option>
          ))}
        </select>
      }
    >
      <p>
        証人点の概算 ({layer.witness.map((x) => Number(x.toPrecision(6))).join(', ')}) mm ·
        公差の概算 {deviationNumber(r.toleranceMm)} mm
      </p>
      <ExactBounds v={v} tolerance={r.toleranceMm} />
      {pending && (
        <select
          aria-label="未評価領域"
          value={cell}
          onChange={(e) => choose(Number(e.target.value))}
        >
          {layer.unresolved.map((c, i) => (
            <option key={i} value={i}>
              {i + 1}/{layer.unresolved.length} · 面 {c.face}
            </option>
          ))}
        </select>
      )}
      <label>
        <input type="checkbox" checked={overlay} onChange={(e) => setOverlay(e.target.checked)} />
        比較先を重ねる（緑）
      </label>
      <Faces r={r} />
    </HistoryView>
  );
}
export function DeviationPanel({ post }: { post: NonNullable<SimulationRunner['cadControl']> }) {
  const [files, filesSet] = useState<(File | undefined)[]>([]);
  const [fields, edit] = useState({
    toleranceMm: '0.5',
    accuracyMm: '0.01',
    budget: '300',
    ids: '',
  });
  const [report, show] = useState<Report>();
  const [open, toggle] = useState(false);
  const [message, say] = useState('');
  const request = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => request.current?.abort(), []);
  const clear = () => {
    request.current?.abort();
    request.current = undefined;
    show(undefined);
    toggle(false);
    say('');
  };
  const ids = fields.ids.trim()
    ? fields.ids
        .trim()
        .split(/[ ,、]+/)
        .map(Number)
    : [];
  const valid =
    files[0] &&
    files[1] &&
    ids.every((n) => Number.isSafeInteger(n) && n > 0) &&
    ids.length <= 256 &&
    new Set(ids).size === ids.length &&
    [fields.toleranceMm, fields.accuracyMm].every(
      (x) => /^\d+(?:\.\d+)?$/.test(x) && x.length <= 32 && Number(x) <= 1e6,
    ) &&
    Number(fields.accuracyMm) > 0 &&
    /^\d+$/.test(fields.budget) &&
    Number(fields.budget) <= 5000;
  async function start() {
    if (!valid || request.current) return;
    clear();
    const controller = new AbortController();
    request.current = controller;
    say('双方向を計算中');
    try {
      const [a, b] = await Promise.all(files.map((f) => stepFile(f!, 4400000)));
      const expected = {
        inputs: { before: stepShapeHash(a.bytes), after: stepShapeHash(b.bytes) },
        accuracyMm: fields.accuracyMm,
        toleranceMm: fields.toleranceMm,
        budgetPerDirection: Number(fields.budget),
        requestedProtection: ids,
      };
      const response = await post(
        'deviation',
        { ...expected, before: a.encoded, after: b.encoded },
        controller.signal,
      );
      if (controller.signal.aborted) return;
      const r = readStepDeviation(response, expected) as Report;
      show(r);
      say('');
    } catch {
      if (!controller.signal.aborted)
        say('判定保留 · STEP、計算環境または結果の整合性を確認してください');
    } finally {
      if (request.current === controller) request.current = undefined;
    }
  }
  const [url, link] = useState('');
  useEffect(() => {
    if (!report) {
      link('');
      return;
    }
    const u = URL.createObjectURL(new Blob([JSON.stringify(report)], { type: 'application/json' }));
    link(u);
    return () => URL.revokeObjectURL(u);
  }, [report]);
  return (
    <details className="step-deviation">
      <summary>STEP面偏差の比較</summary>
      <p>
        選択した2ファイルを計算Hostへ送信します（各4.4
        MBまで）。読込後の面集合を比較し、元CADの変換誤差と強度は評価しません。
      </p>
      {['変更前STEP', '変更後STEP'].map((name, i) => (
        <label key={name}>
          {name}
          <input
            type="file"
            onChange={(e) => {
              clear();
              const a = files.slice();
              a[i] = e.target.files?.[0];
              filesSet(a);
            }}
          />
        </label>
      ))}
      {(
        [
          ['ids', '保護する変更前の面番号'],
          ['toleranceMm', '偏差公差 (mm)'],
          ['accuracyMm', '偏差精度 (mm)'],
          ['budget', '方向別の分割上限'],
        ] as const
      ).map(([k, label]) => (
        <label key={k}>
          {label}
          <input
            value={fields[k]}
            onChange={(e) => {
              clear();
              edit({ ...fields, [k]: e.target.value });
            }}
          />
        </label>
      ))}
      <p>面番号は1からカンマ区切り。指定外の面は変更可能ですが、全体公差は適用されます。</p>
      <button type="button" disabled={!valid || !!request.current} onClick={start}>
        双方向の偏差を検証
      </button>
      <div role="status">{message}</div>
      {report && (
        <section data-testid="deviation-result">
          <strong>{summary(report)}</strong>
          {(['forward', 'reverse'] as const).map((k) => {
            const d = report[k];
            return (
              d && (
                <div key={k}>
                  {directions[k]} · 概算 {d.lowerMm} ～ {d.upperMm} mm · 証人 面{' '}
                  {d.lowerWitness.face} · 未評価 {d.unresolved.length}件
                  <ExactBounds v={d} tolerance={report.toleranceMm} />
                </div>
              )
            );
          })}
          <Faces r={report} />
          {report.regions && (
            <details>
              <summary>変更許可面と入力版</summary>
              <p>
                変更前 {report.regions.allowedBefore.join(', ') || 'なし'}
                <br />
                変更後{' '}
                {report.regions.allowedAfter === null
                  ? '対応未確定'
                  : report.regions.allowedAfter.join(', ') || 'なし'}
              </p>
              <p style={{ overflowWrap: 'anywhere' }}>
                {files[0]?.name} · {report.inputs.before}
                <br />
                {files[1]?.name} · {report.inputs.after}
              </p>
            </details>
          )}
          {report.forward && report.preview?.before && report.preview.after && (
            <button type="button" onClick={() => toggle(true)}>
              偏差を3Dで確認
            </button>
          )}
          {url && (
            <a href={url} download="step-deviation.json">
              偏差JSON
            </a>
          )}
          {open && <Evidence r={report} close={() => toggle(false)} />}
        </section>
      )}
    </details>
  );
}

function ExactBounds({ v, tolerance }: { v: NonNullable<Report['forward']>; tolerance: string }) {
  return (
    <details style={{ overflowWrap: 'anywhere' }}>
      <summary>判定根拠（正確な分数）</summary>
      下界 {v.intervalExactMm[0]} mm
      <br />
      上界 {v.intervalExactMm[1]} mm
      <br />
      公差 {tolerance} mm
    </details>
  );
}
