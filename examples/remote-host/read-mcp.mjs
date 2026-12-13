// Local, in-process Streamable HTTP adapter. No listener or write authority.
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { URL } from 'node:url';
import { createHost } from './host.mjs';
import { Failure, check } from './isolation.mjs';
import { readJson, toolServer } from './server.mjs';

const allowed = new Set(['catalog', 'list', 'read', 'history']);
const { Response } = globalThis;
function refused(status) {
  return new Response(null, {
    status,
    headers: {
      'Cache-Control': 'no-store',
      ...(status === 401 ? { 'WWW-Authenticate': 'Bearer' } : {}),
    },
  });
}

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
  return async (request) => {
    if (request.url !== resource) return refused(404);
    if (request.headers.has('origin') && request.headers.get('origin') !== origin)
      return refused(403);
    if (request.method !== 'POST') return refused(405);
    const token = /^Bearer ([\x21-\x7e]{1,1024})$/.exec(
      request.headers.get('authorization') ?? '',
    )?.[1];
    if (!token) return refused(401);
    let server;
    try {
      const reader = await verify({ resource, token });
      if (
        !reader?.id ||
        !reader.owner ||
        !Array.isArray(reader.scope) ||
        !Number.isSafeInteger(reader.expires) ||
        reader.expires <= Date.now()
      )
        return refused(401);
      const original = store.sign(reader);
      const body = await readJson(request.body ?? [], request.headers.get('content-type'));
      const call = async (context, name, args) => {
        check(allowed.has(name), 'forbidden', 403);
        const data = await host(context, name, args);
        // There is no human review origin on this in-process transport.
        return name === 'read' ? { kind: data.kind, version: data.version } : data;
      };
      server = toolServer(call, { role: 'agent', token: reader, signal: request.signal }, allowed);
      const transport = new WebStandardStreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
      });
      await server.connect(transport);
      const response = await transport.handleRequest(request, { parsedBody: body });
      // No stream or pending dispatch can outlive the second authorization.
      const data = response.body ? await response.arrayBuffer() : null;
      await server.close();
      server = undefined;
      const current = await verify({ resource, token });
      if (
        !current ||
        request.signal.aborted ||
        current.expires <= Date.now() ||
        original !== store.sign(current)
      )
        return refused(401);
      const headers = new globalThis.Headers(response.headers);
      headers.set('Cache-Control', 'no-store');
      return new Response(data, { status: response.status, headers });
    } catch (e) {
      return refused(e instanceof Failure ? e.status : 503);
    } finally {
      if (server) await server.close();
    }
  };
}
