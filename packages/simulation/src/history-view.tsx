import { useState, useEffect, useMemo, useRef, type ReactNode } from 'react';
import { SimulationViewport } from './viewport';
import { fitSharedSources, sharedViews, type SharedView } from './design-view';
import { resultDisplay, resultGradient, type ResultSource } from './results';
import { FrameDownload, ResultTimelineControls } from './result-timeline';
import { historySource, pointSource, type Geometry, type Samples } from './history-geometry';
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
  controls?: ReactNode;
  children?: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null),
    stage = useRef<HTMLDivElement>(null);
  const [view, move] = useState<SharedView>(),
    [pose, setPose] = useState('等角');
  const bounds = useMemo(() => historySource({ vertices: domain, triangles: [] }), [domain]);
  const domainRef = useRef(bounds);
  domainRef.current = bounds;
  const reset = (name: string) => {
    const el = stage.current;
    if (!el || !domainRef.current.nodes.length) return;
    move(fitSharedSources([domainRef.current], el.clientWidth, el.clientHeight, name));
    setPose(name);
  };
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  useEffect(() => {
    const observer = new ResizeObserver(() => reset(pose));
    observer.observe(stage.current!);
    return () => observer.disconnect();
  }, [pose]);
  const { surface, partner, samples } = frame;
  const shown = useMemo(() => {
    const mesh = (s: ResultSource) => resultDisplay(s, 'history', 0, samples?.range ?? [0, 1]);
    const main = samples
      ? mesh(pointSource(samples, frame.radius ?? 0.16))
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
              color: i ? '#117993' : (frame.color ?? '#64758a'),
            },
          ]
        : [],
    );
    return { main, others };
  }, [frame]);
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
      </div>
      <div className="cae-stage" ref={stage}>
        {shown.main && view ? (
          <SimulationViewport
            mesh={shown.main.mesh}
            others={shown.others}
            marks={marks}
            colors={samples ? shown.main.colors : undefined}
            color={frame.color ?? '#169e98'}
            picking={false}
            onPickFace={() => {}}
            shared={view}
            onShared={move}
            outline={false}
            label={frame.title}
          />
        ) : (
          <p>表示形状は未取得</p>
        )}
        <div className="cae-legend">
          {legend ? (
            legend.map((c, i) => (
              <span key={i}>
                <i
                  style={{
                    background: 'rgb(' + c.color.map((x) => Math.round(x * 255)).join(',') + ')',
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
            interval={950}
          />
        )}
        <strong>{frame.value}</strong>
        {children}
        <FrameDownload index={index} axis={axis} snapshot={() => frame} />
      </aside>
    </dialog>
  );
}
