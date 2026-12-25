import { ResultViewControls, useResultView } from './result-view';
import { retained } from './sample-probe';
import type { FrameEvent } from './history-geometry';
import { useState, useEffect, useMemo, useRef, type ReactNode } from 'react';
import { SimulationViewport } from './viewport';
import { useResultCamera } from './use-result-camera';
import { sharedViews } from './design-view';
import { resultDisplay, resultGradient, type ResultSource } from './results';
import { FrameDownload, ResultTimelineControls } from './result-timeline';
import {
  classColor,
  historySource,
  pointSource,
  type Geometry,
  type Samples,
} from './history-geometry';
import './result-workspace.css';
const marks: never[] = [];
export interface SceneFrame {
  surface?: Geometry;
  partner?: Geometry;
  samples?: Samples;
  radius?: number;
  title: string;
  note: string;
  value: string;
  color?: string;
}
export function HistoryView({
  title,
  domain,
  frame,
  index,
  count,
  seek,
  close,
  axis,
  events,
  probe,
  inspect,
  controls,
  children,
}: {
  title: string;
  domain: readonly (readonly number[])[];
  frame: SceneFrame;
  index: number;
  count: number;
  seek: (i: number) => void;
  close: () => void;
  axis: string;
  events?: FrameEvent[];
  probe?: number;
  inspect?: (i: number) => void;
  controls?: ReactNode;
  children?: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [pose, setPose] = useState('等角');
  const bounds = useMemo(() => historySource({ vertices: domain, triangles: [] }), [domain]);
  const { stage, view, move, reset: fit } = useResultCamera([bounds]);
  const reset = (name: string) => {
    fit(name);
    setPose(name);
  };
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  const { surface, partner, samples } = frame;
  const settings = useResultView([bounds]);
  const { section, opacity } = settings;
  const [cuts, toggle] = useState(false);
  const marker = useRef<HTMLDivElement>(null);
  const [selected, select] = useState(false);
  const previous = useRef(probe);
  useEffect(() => {
    if (probe !== previous.current) select(true);
    previous.current = probe;
  }, [probe]);
  const [hit, record] = useState<{ index: number; probe: number; p: number[] }>();
  const location = probe === undefined ? undefined : samples?.points[probe];
  const ids =
    samples?.points.flatMap((p, i) =>
      Number.isFinite(samples.values[i]) && retained(p, section) ? [i] : [],
    ) ?? [];
  const visible = location && probe !== undefined && ids.includes(probe);
  const [event, change] = useState<FrameEvent>();

  const shown = useMemo(() => {
    const mesh = (s: ResultSource) =>
      resultDisplay(s, 'history', 0, samples?.range ?? [0, 1], section);
    const main = samples
      ? mesh(
          pointSource(
            {
              ...samples,
              values: samples.values.map((v, i) =>
                retained(samples.points[i], section) ? v : NaN,
              ),
            },
            frame.radius ?? 0.16,
          ),
        )
      : surface
        ? mesh(historySource(surface))
        : undefined;
    const others = [samples ? surface : undefined, partner].flatMap((g, i) =>
      g
        ? [
            {
              mesh: { ...mesh(historySource(g)).mesh, bodyId: 'layer-' + i },
              marks,
              faded: true,
              opacity: (0.25 * opacity) / 100,
              color: i ? '#117993' : (frame.color ?? '#64758a'),
            },
          ]
        : [],
    );
    return { main, others };
  }, [frame, section, opacity]);
  const legend = samples?.classes;
  return (
    <dialog
      className="cae-review cae-history"
      ref={dialog}
      aria-label={title}
      onClose={(e) => {
        if (!e.currentTarget.open) close();
      }}
      data-step={index}
    >
      <header>
        <div>
          <small>解析履歴 / {title}</small>
          <strong>{frame.title}</strong>
        </div>
        <button type="button" onClick={() => dialog.current?.close()}>
          閉じる ×
        </button>
      </header>
      <div className="cae-tools">
        <select aria-label="視点" value={pose} onChange={(e) => reset(e.target.value)}>
          {Object.keys(sharedViews).map((k) => (
            <option key={k}>{k}</option>
          ))}
        </select>
        <button type="button" onClick={() => reset(pose)}>
          全体表示
        </button>
        {controls}
        <button type="button" onClick={() => toggle(!cuts)}>
          断面・透過
        </button>
      </div>
      <div className="cae-stage" ref={stage}>
        {cuts && (
          <div className="cae-cut">
            <ResultViewControls view={settings} surfaceOnly />
            <button
              type="button"
              onClick={() => {
                settings.reset();
                toggle(false);
              }}
            >
              表示を戻す
            </button>
          </div>
        )}
        {selected && visible && (
          <div className="cae-peak" ref={marker}>
            <span>
              #{probe! + 1}
              <em> · 遮蔽</em>
            </span>
          </div>
        )}
        {shown.main &&
        view &&
        (shown.main.mesh.indices.length > 0 || shown.others.some((o) => o.mesh.indices.length)) ? (
          <SimulationViewport
            mesh={shown.main.mesh}
            others={shown.others}
            marks={marks}
            colors={samples ? shown.main.colors : undefined}
            color={frame.color ?? '#169e98'}
            opacity={samples ? 1 : opacity / 100}
            annotation={selected && visible ? { point: location, ref: marker } : undefined}
            onPoint={
              inspect
                ? (p, t, body) => {
                    if (t === undefined || body !== 'simulation-result') return;
                    const face = shown.main?.sourceFaces?.[t];
                    if (face === undefined) return;
                    const id = ids[Math.floor(face / 8)];
                    if (id !== undefined) {
                      record({ index, probe: id, p });
                      inspect(id);
                      select(true);
                    }
                  }
                : undefined
            }
            picking={false}
            onPickFace={() => {}}
            shared={view}
            onShared={move}
            outline={false}
            label={frame.title}
          />
        ) : (
          <p className="cae-empty">
            {section ? (
              <button type="button" onClick={() => settings.reset()}>
                断面の外 · 解除
              </button>
            ) : (
              '表示形状は未取得'
            )}
          </p>
        )}
        <div className="cae-legend">
          {legend ? (
            legend.map((c, i) => (
              <span key={i}>
                <i
                  style={{
                    background: classColor(c),
                  }}
                />
                {c.label}{' '}
              </span>
            ))
          ) : samples ? (
            <>
              <b>{frame.value}</b>
              <div style={{ background: resultGradient }} />
              {samples.range?.map((v) => Number(v.toPrecision(5))).join(' — ')}
            </>
          ) : (
            frame.value
          )}
        </div>
        <small className="cae-note">{frame.note}</small>
      </div>
      <aside>
        {count > 1 && (
          <ResultTimelineControls
            count={count}
            index={index}
            seek={seek}
            axis={axis}
            label={axis}
            events={events}
            onEvent={(e) => {
              change(e);
              inspect?.(e.points[0]);
              select(true);
            }}
            interval={950}
          />
        )}
        {selected && probe !== undefined && (
          <small>
            積分点 #{probe + 1} {!visible ? '断面外または値なし' : ''}{' '}
            {hit &&
              hit.index === index &&
              hit.probe === probe &&
              '選択時の交点 ' + hit.p.map((x) => x.toFixed(4)).join(', ') + ' mm'}
          </small>
        )}
        {event?.index === index && (
          <small>
            {event.label} · {event.points.length}点 · {event.reason} · 記録増分のみ
          </small>
        )}
        <strong>{frame.value}</strong>
        {children}
        <FrameDownload
          index={index}
          axis={axis}
          snapshot={() => ({
            ...frame,
            probe,
            section,
            // Audit the actual indexed display geometry only on export. The raw frame stays intact.
            display: {
              opacity,
              marker: selected && visible ? probe : null,
              sampleIds: ids,
              layers: [shown.main?.mesh, ...shown.others.map((o) => o.mesh)].map((mesh) => {
                if (!mesh?.indices.length) return null;
                const lo = [Infinity, Infinity, Infinity],
                  hi = [-Infinity, -Infinity, -Infinity];
                for (const i of mesh.indices) {
                  for (let k = 0; k < 3; k++) {
                    const value = mesh.positions[3 * i + k]! + (mesh.origin?.[k] ?? 0);
                    lo[k] = Math.min(lo[k]!, value);
                    hi[k] = Math.max(hi[k]!, value);
                  }
                }
                return { lo, hi, triangles: mesh.indices.length / 3 };
              }),
            },
            events: events?.filter((e) => e.index === index),
          })}
        />
      </aside>
    </dialog>
  );
}
