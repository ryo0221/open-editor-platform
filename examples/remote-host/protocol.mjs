import { Buffer } from 'node:buffer';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { check, Failure } from './failure.mjs';
import { bounded } from './host-runtime.mjs';
export const id = z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/);
const artifactId = id,
  versionId = id,
  requestId = id,
  proposalId = id;
const edit = {
  artifactId,
  versionId,
  requestId,
  summary: z.string().min(1).max(500),
  operations: z
    .array(
      z.strictObject({
        id: z.string().max(120),
        version: z.string().max(40),
        input: z.record(z.string(), z.unknown()),
      }),
    )
    .min(1)
    .max(100),
};
const tools = {
  catalog: [
    'List supported creation templates. Supply kind to discover its operations and writable paths.',
    { kind: id.optional() },
  ],
  list: [
    'List accessible artifacts and current versions.',
    { offset: z.number().int().min(0).max(100000).optional() },
  ],
  create: [
    'Create an empty artifact and save its first version. Use the same requestId on retry.',
    { kind: id, requestId },
  ],
  read: [
    'Read a fixed version. The editor link opens the current artifact for its owner.',
    { artifactId, versionId: id.optional() },
  ],
  prepare: [
    'Prepare operations against this version for human review. Call status for a link and diff.',
    edit,
  ],
  status: [
    'Get a proposal diff, decision and short-lived link for separate human review.',
    { artifactId, proposalId },
  ],
  history: [
    'Read saved version metadata, newest first. Pass next as versionId for the next page.',
    { artifactId, versionId: id.optional() },
  ],
};
const ticket = z
  .string()
  .max(512)
  .regex(/^[\w-]+\.[\w-]+$/);
const decision = { ticket, versionId, requestId, proof: z.string().max(100) };
export const web = {
  view: { ticket },
  accept: decision,
  reject: decision,
  undo: decision,
  prepare: edit,
  status: { artifactId, proposalId },
};
export async function readJson(req, contentType) {
  check(/^application\/json(?:\s*;|$)/i.test(contentType ?? ''), 'json-required', 415);
  const chunks = [];
  let size = 0;
  for await (const piece of req) {
    size += piece.length;
    check(size <= 96 * 1024, 'resource-limit:input', 413);
    chunks.push(piece);
  }
  try {
    const data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    // Reject deep nesting before schema validation and serialization.
    const visit = (v, depth) => {
      if (depth > 40) throw Error();
      if (v && typeof v === 'object')
        for (const [k, x] of Object.entries(v)) {
          if (k === '__proto__' || k === 'constructor' || k === 'prototype') throw Error();
          visit(x, depth + 1);
        }
    };
    visit(data, 0);
    check(data && typeof data === 'object' && !Array.isArray(data), 'invalid-body');
    return data;
  } catch {
    throw new Failure('invalid-body');
  }
}
export const failure = (e) => (e instanceof Failure ? e : new Failure('request-failed', 500));
export function toolServer(call, context, allowed, withWeb = true) {
  const server = new McpServer({ name: 'oep-reference', version: '0.1.0' });
  for (const [name, [description, schema]] of Object.entries(tools)) {
    if (allowed && !allowed.has(name)) continue;
    server.registerTool(
      name,
      {
        description: !withWeb && name === 'read' ? 'Read a fixed version.' : description,
        inputSchema: z.strictObject(schema),
      },
      async (args) => {
        try {
          const data = bounded(await call(context, name, args));
          return { content: [{ type: 'text', text: JSON.stringify(data) }] };
        } catch (e) {
          const error = failure(e);
          return {
            isError: true,
            content: [
              {
                type: 'text',
                text: JSON.stringify({ error: error.message, retryable: error.status === 429 }),
              },
            ],
          };
        }
      },
    );
  }
  return server;
}
export const assets = new Map([
  ['/review', ['text/html', 'review.html']],
  ['/review.js', ['text/javascript', 'review.js']],
  ['/review.css', ['text/css', 'review.css']],
]);
