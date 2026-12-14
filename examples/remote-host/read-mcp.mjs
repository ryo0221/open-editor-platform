import { URL } from 'node:url';
import { createHost } from './host.mjs';
import { check } from './failure.mjs';
import { streamEndpoint } from './stream.mjs';
export { streamEndpoint };
const allowed = new Set(['catalog', 'list', 'read', 'history']);
export async function readEndpoint({ resource, verify, store, inputs }) {
  const origin = new URL(resource).origin;
  check(resource === origin + '/mcp' && origin.startsWith('https://'), 'invalid-resource');
  const host = await createHost({
    store,
    origin,
    inputs,
    authorize(role, reader) {
      check(role === 'agent' && reader.expires > Date.now(), 'unauthorized', 401);
      return reader;
    },
  });
  return streamEndpoint({
    resource,
    verify,
    sign: store.sign,
    tools: () => allowed,
    async dispatch(reader, name, args, signal) {
      const data = await host({ role: 'agent', token: reader, signal }, name, args);
      return name === 'read' ? { kind: data.kind, version: data.version } : data;
    },
  });
}
