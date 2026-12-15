import { useLayoutEffect, useMemo } from 'react';
import {
  FactorySurface,
  FactoryController,
  createFactoryRunner,
  createFactoryExperimentRunner,
} from '@editor-platform/factory';
import '@editor-platform/factory/style.css';
import { bind } from './host.jsx';
const runner = createFactoryRunner(
  () =>
    new globalThis.Worker(new globalThis.URL('./factory-run-worker.js', import.meta.url), {
      type: 'module',
    }),
);
const experimentRunner = createFactoryExperimentRunner(
  () =>
    new globalThis.Worker(new globalThis.URL('./factory-experiment-worker.js', import.meta.url), {
      type: 'module',
    }),
);
export const mount = bind(function Factory({ draft, content, layout }) {
  const controller = useMemo(
    () => new FactoryController({ session: draft, canEdit: () => true, runner, experimentRunner }),
    [draft],
  );
  useLayoutEffect(() => controller.sync(), [controller, content]);
  return (
    <FactorySurface
      controller={controller}
      layout={layout}
      name={content.name}
      hostHistory
      fileOutput={false}
      controlEditing={false}
    />
  );
});
