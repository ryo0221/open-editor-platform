import { useMemo, useLayoutEffect } from 'react';
import { LadderController, LadderSurface } from '@editor-platform/ladder';
import '@editor-platform/ladder/style.css';
import { bind } from './host.jsx';
export const mount = bind(function Ladder({ content, draft }) {
  const controller = useMemo(
    () => new LadderController({ session: draft, canEdit: () => true }),
    [draft],
  );
  useLayoutEffect(() => {
    draft.historyAllowed = () => !controller.state.run.running;
    return () => {
      draft.historyAllowed = () => true;
    };
  }, [draft, controller]);
  useLayoutEffect(() => controller.sync(), [controller, content]);
  return <LadderSurface controller={controller} name={content.name} hostHistory />;
});
