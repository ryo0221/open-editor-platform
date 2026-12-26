import { errorMeasures, errorLabels } from './step-errors';
import { resultStore } from './result-archive';
import { validateAllowables } from './study-archive';
import { simulationInputHash } from '@editor-platform/simulation-core';
import type { Allowables } from './independent';
import { solvePair } from './pair-analysis';
import type { SimulationDocument } from '@editor-platform/simulation-core';
import { solverVersions } from './step-series-store';
import { useLayoutEffect, useEffect, useMemo, useRef, useState } from 'react';
import {
  stepShapeHash,
  displayRatio,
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
        公差の概算 {displayRatio(r.toleranceMm)} mm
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
const archive = resultStore({ prefix: '/__local-pair-inputs', cap: 16 * 1024 * 1024 });
export function DeviationPanel({
  strength,
  restoreStrength,
  post,
  doc,
  studyId,
  conditions,
}: {
  strength: Allowables;
  restoreStrength: (v: Allowables) => void;
  doc: SimulationDocument;
  studyId: string;
  conditions?: (
    before: string,
    selected?: string,
  ) => ReturnType<NonNullable<SimulationRunner['stepConditions']>> & {
    strength: import('./independent').Allowables;
  };
  post: NonNullable<SimulationRunner['cadControl']>;
}) {
  const [files, filesSet] = useState<(File | undefined)[]>([]);
  const [fields, edit] = useState({
    toleranceMm: '0.5',
    accuracyMm: '0.01',
    budget: '300',
    ids: '',
    axis: '',
    offset: '0,0,0',
    before: '',
    after: '',
  });
  const [selected, select] = useState<string[]>([]);
  const [analysis, finish] = useState<Awaited<ReturnType<typeof solvePair>>>();
  const [receipt, record] = useState<object>();
  const [report, show] = useState<Report>();
  const [open, toggle] = useState(false);
  const [message, say] = useState('');
  const request = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => request.current?.abort(), []);
  const clear = () => {
    request.current?.abort();
    request.current = undefined;
    show(undefined);
    record(undefined);
    finish(undefined);
    toggle(false);
    say('');
  };
  const strengthKey = JSON.stringify(strength);
  const previous = useRef(strengthKey);
  useLayoutEffect(() => {
    if (previous.current !== strengthKey) clear();
    previous.current = strengthKey;
  }, [strengthKey]);
  async function manage(action: 'save' | 'load' | 'remove') {
    if (request.current) return;
    clear();
    const ctl = new AbortController();
    request.current = ctl;
    say('保存領域を確認中');
    try {
      const binding = JSON.stringify([simulationInputHash(doc), studyId]);
      if (action === 'remove') {
        await archive.remove();
        ctl.signal.throwIfAborted();
        say('保存した入力を削除しました');
      } else if (action === 'save') {
        validateAllowables(strength);
        const steps = await Promise.all(
          files.map(async (f) => {
            const { bytes, encoded } = await stepFile(f!, 4400000);
            return { encoded, hash: stepShapeHash(bytes), name: f!.name };
          }),
        );
        const written = await archive.put(
          '',
          { version: 1, binding, steps, fields, selected, strength },
          { cancelled: () => ctl.signal.aborted },
        );
        ctl.signal.throwIfAborted();
        if (!written) throw Error();
        say('入力を端末に保存しました');
      } else {
        const v = (await archive.read('')) as {
          version: number;
          binding: string;
          steps: { encoded: string; hash: string; name: string }[];
          fields: typeof fields;
          selected: string[];
          strength: Allowables;
        };
        ctl.signal.throwIfAborted();
        if (
          v?.version !== 1 ||
          v.binding !== binding ||
          !Array.isArray(v.steps) ||
          v.steps.length !== 2 ||
          !Object.keys(fields).every(
            (k) =>
              ((k === 'offset' || k === 'axis') && !(k in v.fields)) ||
              typeof v.fields[k as keyof typeof fields] === 'string',
          ) ||
          !Array.isArray(v.selected) ||
          new Set(v.selected).size !== v.selected.length ||
          !v.selected.every(
            (id) =>
              id !== studyId && doc.studies.some((s) => s.kind === 'linear-static' && s.id === id),
          )
        )
          throw Error('入力またはスタディ不一致');
        validateAllowables(v.strength);
        const restored = v.steps.map(({ encoded, hash, name }) => {
          if (typeof name !== 'string' || typeof encoded !== 'string' || encoded.length > 5900000)
            throw Error();
          const bytes = Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0));
          if (!bytes.length || bytes.length > 4400000 || stepShapeHash(bytes) !== hash)
            throw Error();
          return new File([bytes], name);
        });
        previous.current = JSON.stringify(v.strength);
        restoreStrength(v.strength);
        filesSet(restored);
        edit({ ...v.fields, axis: v.fields.axis ?? '', offset: v.fields.offset ?? '0,0,0' });
        select(v.selected);
        say('入力を復元しました。求解・再開で再検証します');
      }
    } catch {
      if (!ctl.signal.aborted) say('保存・復元不可 · 入力、スタディ、保存内容を確認してください');
    } finally {
      if (request.current === ctl) request.current = undefined;
    }
  }
  const parse = (s: string) =>
    s.trim()
      ? s
          .trim()
          .split(/[ ,、]+/)
          .map(Number)
      : [];
  const ids = parse(fields.ids);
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
  async function start(pair: boolean | 'solve' = false) {
    if (!files[0] || !files[1] || (pair !== true && !valid) || request.current) return;
    clear();
    const controller = new AbortController();
    request.current = controller;
    say(pair ? '独立再解析の入力を確認中' : '双方向を計算中');
    try {
      const [a, b] = await Promise.all(files.map((f) => stepFile(f!, 4400000)));
      if (controller.signal.aborted) return;
      const inputs = { before: stepShapeHash(a.bytes), after: stepShapeHash(b.bytes) };
      const payload = { inputs, before: a.encoded, after: b.encoded };
      const expected = {
        inputs,
        accuracyMm: fields.accuracyMm,
        toleranceMm: fields.toleranceMm,
        budgetPerDirection: Number(fields.budget),
        requestedProtection: ids,
      };
      if (pair && conditions) {
        let editor;
        try {
          editor = conditions(inputs.before);
        } catch (e) {
          say('判定保留 · ' + (e instanceof Error ? e.message : '解析条件を確認してください'));
          return;
        }
        const data = (await post('pair', { ...payload, editor }, controller.signal)) as {
          status: string;
          reason?: string;
          side?: string;
          inputs?: typeof inputs;
          versions?: object;
          unit?: string;
          solids?: Record<string, { faceCount: number; volumeMm3: number }>;
        };
        if (controller.signal.aborted) return;
        if (data.status === 'held') {
          say('判定保留 · ' + [data.side, data.reason].filter(Boolean).join(' '));
          return;
        }
        if (
          data.status !== 'loaded' ||
          data.unit !== 'mm' ||
          !data.versions ||
          data.inputs?.before !== inputs.before ||
          data.inputs.after !== inputs.after ||
          !data.solids
        )
          throw Error();
        const versions = solverVersions(data.versions, 'pair');
        for (const shape of [data.solids.before, data.solids.after]) {
          if (
            !Number.isSafeInteger(shape.faceCount) ||
            shape.faceCount <= 0 ||
            !(shape.volumeMm3 > 0) ||
            !Number.isFinite(shape.volumeMm3)
          )
            throw Error();
        }
        if (pair === 'solve') {
          const response = await post('deviation', { ...expected, ...payload }, controller.signal);
          controller.signal.throwIfAborted();
          const r = readStepDeviation(response, expected) as Report;
          show(r);
          const before = parse(fields.before),
            after = parse(fields.after);
          const policy = {
            ...expected,
            edits: before.length || after.length ? [{ id: 'editor', before, after }] : [],
          };
          const axis = ['X', 'Y', 'Z'].indexOf(fields.axis);
          const parts = fields.offset.split(',').map((x) => x.trim());
          if (
            fields.axis &&
            (axis < 0 ||
              parts.length !== 3 ||
              parts.some((x) => !/^-?\d+$/.test(x) || !Number.isSafeInteger(Number(x))))
          )
            throw Error('変更後の配置を確認してください');
          const result = await solvePair(
            doc,
            studyId,
            editor,
            selected.map((id) => ({ id, editor: conditions(inputs.before, id) })),
            policy,
            r,
            versions,
            payload,
            post,
            controller.signal,
            say,
            fields.axis
              ? {
                  rotation: [0, 1, 2, 3].map((i) => Number(i === axis)),
                  translation: parts.map(Number),
                }
              : editor.placement,
          );
          controller.signal.throwIfAborted();
          finish(result);
          const levels = result.stages.flatMap((s) => s.levels);
          say(
            '求解完了 · 再利用 ' +
              levels.filter((l) => l.reused).length +
              ' / ' +
              levels.length +
              (levels.some((l) => l.saveError) ? ' · 保存失敗' : ' · 保存済み'),
          );
          return;
        }
        record({ ...data, versions, editor });
        say(
          '読込確認 · ' +
            data.solids.before.faceCount +
            '面 → ' +
            data.solids.after.faceCount +
            '面（mm）· 条件転送・求解は未実施',
        );
        return;
      }
      const response = await post('deviation', { ...expected, ...payload }, controller.signal);
      if (controller.signal.aborted) return;
      const r = readStepDeviation(response, expected) as Report;
      show(r);
      say('');
    } catch (error) {
      if (!controller.signal.aborted)
        say(
          '判定保留 · ' +
            (error instanceof Error
              ? error.message
              : 'STEP、計算環境または結果の整合性を確認してください'),
        );
    } finally {
      if (request.current === controller) request.current = undefined;
    }
  }
  const [url, link] = useState('');
  useEffect(() => {
    if (!report && !receipt) {
      link('');
      return;
    }
    const u = URL.createObjectURL(
      new Blob([JSON.stringify(analysis ? { ...analysis, report } : (report ?? receipt))], {
        type: 'application/json',
      }),
    );
    link(u);
    return () => URL.revokeObjectURL(u);
  }, [report, receipt, analysis]);
  return (
    <details className="step-deviation">
      <summary>STEP面偏差の比較</summary>
      <p>
        選択した2ファイルを計算Hostへ送信します（各4.4
        MBまで）。読込後の面集合を比較し、元CADの変換誤差と強度は評価しません。
      </p>
      <p>{files.map((f) => f?.name).join(' → ')}</p>
      <p>
        このブラウザにSTEP・面指定・強度・荷重ケース選択を1組保存します。同じ解析入力でのみ復元できます。
      </p>
      <button type="button" disabled={!valid || !!request.current} onClick={() => manage('save')}>
        入力を端末に保存
      </button>
      <button type="button" disabled={!!request.current} onClick={() => manage('load')}>
        入力を復元
      </button>
      <button type="button" disabled={!!request.current} onClick={() => manage('remove')}>
        保存した入力を削除
      </button>
      {['変更前STEP', '変更後STEP'].map((name, i) => (
        <label key={name}>
          {name}
          <input
            aria-label={name}
            key={files[i]?.name}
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
      <p>面番号は1からカンマ区切り。単独の偏差比較では指定外の面にも全体公差を適用します。</p>
      <button type="button" disabled={!valid || !!request.current} onClick={() => start()}>
        双方向の偏差を検証
      </button>
      {conditions && (
        <button
          type="button"
          disabled={!files[0] || !files[1] || !!request.current}
          onClick={() => start(true)}
        >
          現在の解析条件と2つのSTEPを送信して読込確認
        </button>
      )}
      {conditions && (
        <>
          <p>
            保護する面に荷重面と固定面を含め、変更を許可する面を両方のSTEPで指定してください。前後とも現在の配置を使用します。
          </p>
          {doc.studies
            .filter((s) => s.kind === 'linear-static' && s.id !== studyId)
            .map((s) => (
              <label key={s.id}>
                <input
                  type="checkbox"
                  checked={selected.includes(s.id)}
                  onChange={(e) => {
                    clear();
                    select(
                      e.target.checked ? [...selected, s.id] : selected.filter((id) => id !== s.id),
                    );
                  }}
                />
                追加の荷重ケース · {s.name}
              </label>
            ))}
          <label>
            変更後の絶対配置
            <select
              value={fields.axis}
              onChange={(e) => {
                clear();
                edit({ ...fields, axis: e.target.value });
              }}
            >
              <option value="">変更前と同じ</option>
              {['X', 'Y', 'Z'].map((axis) => (
                <option key={axis} value={axis}>
                  {axis}軸まわり180°
                </option>
              ))}
            </select>
          </label>
          {fields.axis && (
            <label>
              回転後の移動 X,Y,Z (mm)
              <input
                value={fields.offset}
                onChange={(e) => {
                  clear();
                  edit({ ...fields, offset: e.target.value });
                }}
              />
            </label>
          )}
          <small>
            保護面と変更許可領域が一致する配置のみ。部分圧力は変更前の作用位置を維持します。3D偏差はSTEP座標で表示します。
          </small>
          {(['before', 'after'] as const).map((k) => (
            <label key={k}>
              {k === 'before' ? '変更前' : '変更後'}の変更許可面
              <input
                value={fields[k]}
                onChange={(e) => {
                  clear();
                  edit({ ...fields, [k]: e.target.value });
                }}
              />
            </label>
          ))}
          <button
            type="button"
            disabled={!valid || !ids.length || !!request.current}
            onClick={() => start('solve')}
          >
            条件を転送して求解・再開
          </button>
          {request.current && (
            <button
              type="button"
              onClick={() => {
                clear();
                say('中断 · 保存済みの段から再開できます');
              }}
            >
              中断
            </button>
          )}
        </>
      )}
      <div role="status">{message}</div>
      {analysis && (
        <section data-testid="pair-result">
          {analysis.stages.map((s) => (
            <div key={s.side}>
              <strong>{s.side === 'before' ? '変更前' : '変更後'}</strong>
              {s.cases.length > 1 && (
                <div>
                  強度比が最大のケース · {s.ranking.worst ?? '未確定'}{' '}
                  {s.ranking.close.length > 0 && '（範囲重複あり）'}
                </div>
              )}
              {s.cases.map((c) => {
                const last = s.levels.at(-1)!.answer.cases.find((x) => x.id === c.id)!;
                return (
                  <div key={c.id}>
                    {c.id} · 最大ミーゼス応力 {last.vm.toPrecision(5)} MPa · 変位{' '}
                    {last.disp.toPrecision(5)} mm
                    <div>
                      降伏 {c.yield.result} {c.yield.factor?.toPrecision(4)} · 脆性引張{' '}
                      {c.brittle.result} {c.brittle.factor?.toPrecision(4)}
                    </div>
                    {!analysis.editor.strength.applicable && (
                      <div>材料強度の適用条件が未確認です</div>
                    )}
                    <div>{c.holds.join(' · ')}</div>
                    {c.comparison && (
                      <details>
                        <summary>境界変更とメッシュの観測差 · {c.comparison.observed}</summary>
                        {errorMeasures.map((m) => {
                          const row = c.comparison!.errors[m];
                          const pct = (n: number | null) =>
                            n === null ? '比較不能' : (n * 100).toPrecision(4) + '%';
                          return (
                            <div key={m}>
                              {errorLabels[m]} · 変化 {pct(row.independent)} · 両側の離散化幅込み{' '}
                              {pct(row.upper)}
                            </div>
                          );
                        })}
                        <p>
                          採用 · {c.comparison.adoption}（{c.comparison.reason}）
                        </p>
                      </details>
                    )}
                  </div>
                );
              })}
            </div>
          ))}
          <p>各立体の評価です。設計変更の採用判定は保留です。</p>
          <a href={url} download="step-results.json">
            独立再解析の結果JSON
          </a>
        </section>
      )}
      {receipt && (
        <a href={url} download="step-pair.json">
          独立再解析の入力JSON
        </a>
      )}
      {report && (
        <section data-testid="deviation-result">
          <strong>{summary(report)}</strong>
          {report.trimCover && (
            <p>
              再構成した全{report.trimCover.pairs.length}面 · 偏差下界（順／逆）
              {report.trimCover.forward.lowerExactMm} ／ {report.trimCover.reverse.lowerExactMm} mm
              · 共通上界 {report.trimCover.upperMm} mm。保護面の転送は保留です。
            </p>
          )}
          {report.sectionBound && (
            <p>
              再構成した全{report.sectionBound.pairs.length}面の双方向偏差上界{' '}
              {report.sectionBound.upperExactMm} mm。保護対象の同一性・応力誤差は未保証です。
            </p>
          )}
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
          {url && !analysis && (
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
