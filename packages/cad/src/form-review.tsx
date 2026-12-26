import { useState, useRef } from 'react';
import {
  currentConfigurationValues,
  configurationReviewBytes,
  type CadJointValues,
  reviewConfigurations,
  type ConfigurationReview,
} from '@editor-platform/cad-core';
import type { CadSnapshot } from './controller';
import type { CadAssembly } from './assembly';

function jointValues(values?: CadJointValues) {
  if (!values) return '未指定';
  return Object.entries(values)
    .map(([axis, value]) => {
      if ('literalRad' in value)
        return (
          axis +
          ' ' +
          Number(((value.literalRad * 180) / Math.PI).toFixed(6)) +
          '° (' +
          value.literalRad +
          ' rad)'
        );
      if ('literalMm' in value) return axis + ' ' + value.literalMm + ' mm';
      if ('parameterId' in value) return axis + ' ' + value.parameterId;
      return axis + ' ' + JSON.stringify(value);
    })
    .join(' / ');
}

export function FormReview({
  assembly,
  snapshot,
  disabled,
}: {
  assembly: CadAssembly;
  snapshot: CadSnapshot;
  disabled: boolean;
}) {
  const [review, setReview] = useState<{
    file: string;
    hash: string;
    rows: ConfigurationReview[];
  }>();
  const [id, setId] = useState('');
  const [agreed, setAgreed] = useState(false);
  const [note, setNote] = useState('');
  const generation = useRef(0);
  function clear(message: string) {
    generation.current++;
    setReview(undefined);
    setId('');
    setAgreed(false);
    setNote(message);
  }
  async function load(file: File) {
    clear('');
    const ticket = generation.current;
    try {
      if (file.size > configurationReviewBytes) throw Error('4 MiB 以下のファイルを選んでください');
      const json = await file.text();
      if (generation.current !== ticket) return;
      const rows = reviewConfigurations(snapshot.content, json);
      setReview({ file: file.name, hash: snapshot.contentHash, rows });
    } catch (e) {
      if (generation.current === ticket)
        setNote(
          '読込に失敗しました。' + (e instanceof Error ? e.message : 'JSON を確認してください'),
        );
    }
  }
  const row = review?.rows.find((r) => r.id === id);
  const stale = review && review.hash !== snapshot.contentHash;
  const candidate = row?.candidate;
  const baseline =
    row?.current?.values ??
    (row && !stale ? currentConfigurationValues(snapshot.content) : undefined);
  return (
    <details className="cad-form cad-form-review">
      <summary>姿勢ファイルと比較</summary>
      <p className="cad-muted">
        関節と形態の JSON を選択します。姿勢の順番から動きを作ることはありません。
      </p>
      <input
        type="file"
        aria-label="姿勢ファイル"
        accept=".json,application/json"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (file) void load(file);
        }}
      />
      {review && (
        <>
          <p>
            {review.file} ・ 組立 {review.rows.filter((r) => r.current).length} 件 ・ 候補{' '}
            {review.rows.filter((r) => r.incoming).length} 件
          </p>
          <label>
            照合する姿勢
            <select
              value={id}
              onChange={(e) => {
                setId(e.target.value);
                setAgreed(false);
                setNote('');
              }}
            >
              <option value="">選択してください</option>
              {review.rows.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.id} {r.current?.name ?? r.incoming?.name} ・{' '}
                  {!r.incoming
                    ? '組立のみ'
                    : !r.current
                      ? '候補のみ'
                      : r.reason
                        ? '要確認'
                        : '変更 ' + r.changes.length + ' 関節'}
                </option>
              ))}
            </select>
          </label>
          {stale && <p role="alert">組立が変更されました。ファイルを読み直してください。</p>}
          {row && (
            <>
              {row.reason && <p role="alert">{row.reason}</p>}
              {row.incoming && <p>候補名 {row.incoming.name}</p>}
              {row.changes.map((key) => (
                <details key={key}>
                  <summary>{key}</summary>
                  <p>組立 {jointValues(baseline?.[key])}</p>
                  <p>候補 {jointValues(row.incoming?.values[key])}</p>
                </details>
              ))}
              {candidate && (
                <>
                  <details>
                    <summary>引き継ぐ関節 {row.inherited.length} 件</summary>
                    {row.inherited.map((key) => (
                      <p key={key}>
                        {key} {jointValues(candidate.values[key])}
                      </p>
                    ))}
                  </details>
                  <label>
                    <input
                      type="checkbox"
                      checked={agreed}
                      disabled={disabled || !!stale}
                      onChange={(e) => setAgreed(e.target.checked)}
                    />
                    ファイルにない関節は{row.current ? '組立の同じ ID の姿勢' : '組立の現在値'}
                    から引き継ぎ、動きの参照は維持する
                  </label>
                  <button
                    type="button"
                    disabled={disabled || !agreed || !!stale}
                    onClick={async () => {
                      const ticket = generation.current;
                      const ok = await assembly.adoptForm(candidate, review.hash);
                      if (ticket === generation.current) {
                        if (ok) clear('別の姿勢として追加しました。');
                        else setNote('追加できません。権限、姿勢数、診断を確認してください。');
                      }
                    }}
                  >
                    別姿勢として採用
                  </button>
                </>
              )}
            </>
          )}
          <div className="cad-row">
            <button type="button" onClick={() => clear('現行の姿勢を維持しました。')}>
              現行維持
            </button>
            <button type="button" onClick={() => clear('比較を取り消しました。')}>
              取消
            </button>
          </div>
        </>
      )}
      {note && <p role="status">{note}</p>}
    </details>
  );
}
