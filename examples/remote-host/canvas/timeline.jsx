import { useMemo, useState } from 'react';
import {
  evaluateAnimation2,
  frameStep2,
  prepareAnimation2,
} from '@editor-platform/animation-core/v2';
import { animationSceneSvg2 } from '@editor-platform/animation-player/v2';

// Use the same evaluator as the native player. Frame selection is view state.
export function Timeline({ content }) {
  const source = useMemo(() => prepareAnimation2(content), [content]);
  const [frame, setFrame] = useState(0);
  const composition = content.compositions.find((c) => c.id === content.rootCompositionId);
  const step = frameStep2(composition);
  const last = Math.ceil(composition.duration / step) - 1;
  const tick = frame * step;
  const scene = evaluateAnimation2(source, composition.id, tick, []);
  const svg = animationSceneSvg2(scene, undefined, true, false);
  return (
    <figure>
      <figcaption>
        {composition.name} · {frame + 1} / {last + 1} フレーム
      </figcaption>
      <img
        alt="アニメーションの選択フレーム"
        src={'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg)}
      />
      <input
        aria-label="フレームを選択"
        type="range"
        min={0}
        max={last}
        value={frame}
        onChange={(e) => setFrame(e.target.valueAsNumber)}
      />
    </figure>
  );
}
