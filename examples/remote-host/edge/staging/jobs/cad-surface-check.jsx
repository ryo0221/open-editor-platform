// Browser-only fixture. The same controller and session as the native Host,
// without a storage connection, credentials or any public routes.
import { contentHash } from '@editor-platform/artifact-core';
import { dimensions } from '../../../cad-dimensions.mjs';
import { cadContentHash } from '@editor-platform/cad-core';
import { createRoot } from 'react-dom/client';
import { EditorSession } from '@editor-platform/editor-core';
import { CadSurface, createCadBinding } from '@editor-platform/cad';
import '@editor-platform/cad/style.css';
import '@editor-platform/editor-ui/styles.css';

// A test-only port for the two solids actually evaluated by the pinned kernel.
// No document from the page is sent to Node for execution.
function measuredShapes(kernel, shapes, miss) {
  const entries = new Map(shapes.map((shape) => [shape.evaluation.contentHash, shape]));
  return {
    terminate() {
      entries.clear();
    },
    postMessage(message) {
      globalThis.queueMicrotask(() => {
        if (message.type === 'init' && message.build.buildHash === kernel.buildHash)
          return this.onmessage({ data: { type: 'ready', buildHash: kernel.buildHash } });
        const shape = entries.get(message.candidateHash);
        if (
          message.type !== 'evaluate' ||
          !shape ||
          shape.evaluation.buildHash !== kernel.buildHash ||
          cadContentHash(message.document) !== message.candidateHash
        ) {
          miss();
          return this.onerror(Error('unmeasured shape'));
        }
        this.onmessage({
          data: {
            type: 'result',
            requestId: message.requestId,
            generation: message.generation,
            ...shape,
          },
        });
      });
    },
  };
}
export function open(content, kernel, shapes) {
  let misses = 0;
  const results = [];
  const policies = [];
  function liveWorker() {
    const worker = new globalThis.Worker('/worker.js', { type: 'module' });
    worker.addEventListener('message', ({ data }) => {
      if (data.type === 'policy') policies.push(data);
      if (data.type === 'result') {
        const mesh = data.meshes.find((m) => m.bodyId === 'plate');
        results.push({ evaluation: data.evaluation, triangles: mesh?.indices.length / 3 });
      }
    });
    return worker;
  }
  const session = new EditorSession(content);
  const binding = createCadBinding({
    session,
    build: { ...kernel, moduleUrl: '/kernel.js', wasmUrl: '/kernel.wasm' },
    spawnWorker: shapes ? () => measuredShapes(kernel, shapes, () => misses++) : liveWorker,
    canEdit: () => true,
    permissionGeneration: () => 1,
    memory: null,
  });
  const root = createRoot(globalThis.document.getElementById('part'));
  root.render(<CadSurface controller={binding.controller} />);
  return {
    async changes() {
      binding.flushInputs();
      const draft = session.content;
      return { operations: dimensions(content, draft), resultHash: await contentHash(draft) };
    },
    missed: () => misses,
    inspect: () => ({ results, policies }),
    read() {
      binding.flushInputs();
      return session.content;
    },
    close() {
      root.unmount();
      binding.dispose();
    },
  };
}
