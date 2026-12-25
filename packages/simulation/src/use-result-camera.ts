import { useEffect, useRef, useState } from 'react';
import { fitSharedSources, resizeSharedView, type SharedView } from './design-view';
import type { ResultSource } from './results';

/** One camera for the whole review session, across frames, pane counts and rotations. */
export function useResultCamera(sources: ResultSource[], split = false) {
  const stage = useRef<HTMLDivElement>(null);
  const [view, move] = useState<SharedView>();
  const previous = useRef<[number, number] | undefined>(undefined);
  const models = useRef(sources);
  models.current = sources;
  const columns = split ? 2 : 1;
  const reset = (key = '等角') => {
    const el = stage.current;
    if (el) move(fitSharedSources(models.current, el.clientWidth / columns, el.clientHeight, key));
  };
  useEffect(() => {
    const el = stage.current!;
    const resize = () => {
      const size: [number, number] = [el.clientWidth / columns, el.clientHeight];
      const before = previous.current;
      if (!size[0] || !size[1] || (before && size[0] === before[0] && size[1] === before[1]))
        return;
      previous.current = size;
      const data = models.current;
      move((old) =>
        old && before
          ? resizeSharedView(old, data, before, size)
          : fitSharedSources(data, ...size, '等角'),
      );
    };
    const observer = new ResizeObserver(resize);
    observer.observe(el);
    resize();
    return () => observer.disconnect();
  }, [columns]);
  return { stage, view, move, reset };
}
