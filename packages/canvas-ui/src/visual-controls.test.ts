import { createElement } from 'react';
import { EditorWordingProvider } from '@editor-platform/editor-ui';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { VisualInspector } from './visual-controls';
import { canvasUiWording } from './wording';

it('localizes geometry labels and guidance without changing input names', () => {
  const html = renderToStaticMarkup(
    createElement(EditorWordingProvider, {
      locale: 'ja',
      sets: [canvasUiWording],
      children: createElement(VisualInspector, {
        items: [
          {
            id: 'box',
            kind: 'shape',
            text: '',
            fill: '#ffffff',
            bounds: { x: 1, y: 2, width: 30, height: 40 },
          },
        ],
        onGeometry: () => {},
        onPatch: () => {},
      }),
    }),
  );
  for (const name of ['x', 'y', 'width', 'height'])
    expect(html).toContain('aria-label="Element ' + name + '"');
  for (const label of ['横の位置', '縦の位置', '幅', '高さ'])
    expect(html).toContain(label + '（px）');
  expect(html).toContain('位置と大きさは px で指定します。');
});
