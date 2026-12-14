import { exportDesignSvg, exportDesignFrameAreaSvg } from '@editor-platform/design/model';
import { ProductionLine } from './production-line.jsx';
import { Timeline } from './timeline.jsx';
import { contract } from '../owner-operations.mjs';
// Browser-only companions of the same headless definitions. No Host credentials,
// remote loaders, persistence port, editor session or command dispatcher.
import { pairKinds } from '@editor-platform/artifact-kinds';
import { documentSchema, contentToNode } from '@editor-platform/document/engine';
import { DOMSerializer } from 'prosemirror-model';
import { exportSlideSvg } from '@editor-platform/slide/model';
import { ScheduleSurface } from '@editor-platform/schedule/view';
import { EstimateSurface } from '@editor-platform/estimate';
import '@editor-platform/estimate/styles.css';
import { ladderInitialState } from '@editor-platform/ladder-core';
import { LadderDiagramView } from '@editor-platform/ladder';
import '@editor-platform/ladder/style.css';
import { useLayoutEffect, useRef } from 'react';
import { templates } from '../templates.mjs';

function DocumentPage({ content, other }) {
  const root = useRef(null);
  useLayoutEffect(() => {
    const detached = document.implementation.createHTMLDocument();
    const fragment = DOMSerializer.fromSchema(documentSchema).serializeFragment(
      contentToNode(content).content,
      { document: detached },
    );
    for (const link of fragment.querySelectorAll('a')) link.removeAttribute('href');
    for (const image of fragment.querySelectorAll('img'))
      if (!/^data:image\/(png|jpeg|gif|webp);base64,/i.test(image.getAttribute('src') ?? ''))
        image.replaceWith(document.createTextNode(image.alt || '画像を表示できません'));
    if (other) {
      const blocks = new Map(other.blocks.map((b) => [b.id, JSON.stringify(b)]));
      const current = new Map(content.blocks.map((b) => [b.id, b]));
      for (const node of fragment.querySelectorAll('[data-block-id]')) {
        const block = current.get(node.dataset.blockId);
        if (block && blocks.get(block.id) !== JSON.stringify(block))
          node.classList.add('oep-change');
      }
    }
    root.current.replaceChildren(fragment);
  }, [content, other]);
  return <div className="oep-paper" ref={root} />;
}

function Deck({ content }) {
  return content.slides.map((slide, i) => (
    <figure key={slide.id}>
      <figcaption>
        {i + 1} · {slide.title}
      </figcaption>
      <img
        alt={slide.title || String(i + 1)}
        src={
          'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(exportSlideSvg(content, slide))
        }
      />
    </figure>
  ));
}

const deny = () => false;
const unavailable = () => {
  throw Error('Read-only');
};
const estimatePort = {
  canRead: deny,
  canEdit: deny,
  canExport: deny,
  inputsReady: deny,
  revision: () => 'snapshot',
  generation: () => 0,
  execute: unavailable,
  flush: () => {},
};

function surface(kind, View) {
  const [definition] = contract(kind);
  return { definition, kind: definition.kind, View, editor: '/edit/' + definition.kind };
}
function Artwork({ content }) {
  const pages = content.pagination?.pages ?? [];
  // Use an image document, never inject serialized artwork into the Host DOM.
  const image = (svg, label) => (
    <img alt={label} src={'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg)} />
  );
  return (
    <>
      {pages.map(({ frameId }, index) => (
        <figure key={frameId}>
          <figcaption>ページ {index + 1}</figcaption>
          {image(exportDesignFrameAreaSvg(content, frameId), 'ページ ' + (index + 1))}
        </figure>
      ))}
      {(!pages.length ||
        content.elements.some((e) => !e.parentId && !pages.some((p) => p.frameId === e.id))) && (
        <figure>
          <figcaption>全体</figcaption>
          {image(exportDesignSvg(content), '全体')}
        </figure>
      )}
    </>
  );
}
const entries = [
  surface('factory', ProductionLine),
  surface('design', Artwork),
  surface('animation', Timeline),
  surface('document', DocumentPage),
  surface('slide', Deck),
  surface('schedule', ({ content }) => (
    <ScheduleSurface content={content} readOnly execute={deny} />
  )),
  surface('estimate', ({ content }) => (
    <EstimateSurface
      port={{ ...estimatePort, read: () => content }}
      worker={unavailable}
      save={unavailable}
      history={unavailable}
    />
  )),
  surface('ladder', ({ content }) => (
    <LadderDiagramView
      name={content.name}
      doc={content}
      ladder={ladderInitialState(content)}
      power={{}}
    />
  )),
];
export const surfaces = pairKinds(
  templates.map((kind) => {
    const entry = entries.find((e) => e.kind === kind);
    if (!entry) throw Error('Missing read-only surface: ' + kind);
    return entry.definition;
  }),
  entries,
  'read-only canvas',
);
