import { useMemo } from 'react';
import { LadderController, LadderSurface } from '@editor-platform/ladder';
import '@editor-platform/ladder/style.css';
import { bind } from './host.jsx';
export const mount = bind(function Ladder({ content, draft }) {
  const controller = useMemo(
    () => new LadderController({ session: draft, canEdit: () => true }),
    [draft],
  );
  return <LadderSurface controller={controller} name={content.name} hostHistory />;
});
