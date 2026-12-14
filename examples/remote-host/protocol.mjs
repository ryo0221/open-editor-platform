import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { Failure } from './failure.mjs';
import { bounded, stagingLimit } from './host-runtime.mjs';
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
    'Read a fixed version. Show editEditor as 「Editor で開く」 (owner sign-in, 5 min). openEditor is the read-only snapshot. The editor link opens the current artifact for review.',
    { artifactId, versionId: id.optional() },
  ],
  prepare: [
    'Prepare operations against this version for human review. Call status for a link and diff.',
    edit,
  ],
  status: [
    'Poll a background operation with jobId alone, or get a proposal diff and decision. Show editEditor as 「Editor で開く」 (owner sign-in, 5 min), openEditor for the read-only comparison and editor for separate human review.',
    { artifactId: artifactId.optional(), proposalId: proposalId.optional(), jobId: id.optional() },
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
  save: { ...decision, operations: edit.operations, resultHash: z.string().min(1).max(128) },
  prepare: edit,
  status: { artifactId, proposalId },
};
export { readJson } from './read-json.mjs';
export const failure = (e) => (e instanceof Failure ? e : new Failure('request-failed', 500));
export function toolServer(call, context, allowed, withWeb = true, apps, large = false) {
  const server = new McpServer({
    name: 'oep-reference',
    ...(context?.displayName ? { title: 'Open Editor Platform · ' + context.displayName } : {}),
    version: '0.1.0',
  });
  apps?.register(server);
  for (const [name, [description, schema]] of Object.entries(tools)) {
    if (allowed && !allowed.has(name)) continue;
    server.registerTool(
      name,
      {
        description: !withWeb && name === 'read' ? 'Read a fixed version.' : description,
        inputSchema: z.strictObject(schema),
        ...(apps?.tools.has(name) ? { _meta: apps.metadata } : {}),
      },
      async (args) => {
        try {
          if (
            name === 'status' &&
            !(args.jobId
              ? !args.artifactId && !args.proposalId
              : args.artifactId && args.proposalId)
          )
            throw new Failure('invalid-input');
          const response = await call(context, name, args);
          if (apps?.tools.has(name) && !args.jobId) return apps.result(name, response);
          const data = bounded(response, large ? stagingLimit : undefined);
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
