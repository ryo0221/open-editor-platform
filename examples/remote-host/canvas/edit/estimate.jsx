import { useMemo } from 'react';
import { EstimateSurface } from '@editor-platform/estimate';
import '@editor-platform/estimate/styles.css';
import { bind } from './host.jsx';
export const mount = bind(function Estimate({
  draft,
  inputs,
  save,
  history,
  select,
  registerInput,
}) {
  const port = useMemo(
    () => ({
      read: () => draft.content,
      revision: () => JSON.stringify(draft.revision),
      generation: () => 0,
      canEdit: () => true,
      canRead: () => true,
      canExport: () => false,
      inputsReady: () => !inputs.getSnapshot().composing,
      flush: () => inputs.flush(),
      execute: draft.execute,
    }),
    [draft, inputs],
  );
  return (
    <EstimateSurface
      port={port}
      save={save}
      history={history}
      select={select}
      registerInput={registerInput}
      canAdoptResults={false}
    />
  );
});
