// Pure seed commands for registered kinds. Keep the SDK schema, validation
// and the same artifact identity when moving between workspaces.
import { insertDesignPage } from '@editor-platform/design/pagination';

const starters = new Map([
  ['design', insertDesignPage({ x: 0, y: 0, width: 600, height: 800 }, 'page-1')],
]);

export function initialContent(sdk, kind, initial) {
  const starter = starters.get(kind);
  if (!starter) return initial;
  const content = starter.apply(initial);
  if (!sdk.validate(kind, content)) throw Error('invalid-template');
  return content;
}
