import { AnimationSurface2 } from '@editor-platform/animation/v2';
import { bind } from './host.jsx';

export const mount = bind(function Timeline({ draft, content, inputs, execute, history }) {
  return (
    <AnimationSurface2
      content={content}
      inputs={inputs}
      execute={execute}
      history={history}
      read={() => draft.content}
      canExport={() => false}
      sourceControls={false}
      readOnly={false}
    />
  );
});
