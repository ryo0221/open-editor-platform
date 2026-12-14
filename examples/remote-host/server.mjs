import { createServer } from 'node:https';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Buffer } from 'node:buffer';
import { URL, fileURLToPath } from 'node:url';
import process from 'node:process';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';
import { openStore } from './store.mjs';
import { bounded, createHost } from './host.mjs';
import { Failure, check } from './isolation.mjs';

const id = z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/);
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
const access = z.array(
  z.strictObject({
    owner: id,
    id,
    role: z.enum(['human', 'agent']),
    sha256: z.string().regex(/^[0-9a-f]{64}$/),
    scope: z.union([z.literal('*'), z.array(id)]),
    create: z.boolean(),
    expires: z.number().int().positive(),
  }),
);
export function fileAccess(path) {
  const read = () => access.parse(JSON.parse(readFileSync(path, 'utf8')));
  const authorize = (role, token) => {
    const grants = read();
    const digest = createHash('sha256').update(token).digest('hex');
    const matches = grants.filter((g) => g.sha256 === digest);
    const [user] = matches;
    check(
      matches.length === 1 && user.role === role && user.expires > Date.now(),
      'unauthorized',
      401,
    );
    return user;
  };
  authorize.active = (matches) => {
    const grants = read();
    const user = grants.find((g) => g.expires > Date.now() && matches(g));
    return !!user && grants.filter((g) => g.sha256 === user.sha256).length === 1;
  };
  return authorize;
}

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
const failure = (e) => (e instanceof Failure ? e : new Failure('request-failed', 500));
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
async function mcp(req, res, body, call, context) {
  const server = toolServer(call, context);
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  res.once('close', () => void server.close());
  await server.connect(transport);
  await transport.handleRequest(req, res, body);
}
export const assets = new Map([
  ['/review', ['text/html', 'review.html']],
  ['/review.js', ['text/javascript', 'review.js']],
  ['/review.css', ['text/css', 'review.css']],
]);
export async function start({ dbPath, secret, authorize, key, cert, port = 0, publicOrigin, now }) {
  const store = openStore(dbPath, secret);
  let call, origin;
  const server = createServer(
    { key, cert, minVersion: 'TLSv1.2', requestTimeout: 15000, headersTimeout: 10000 },
    async (req, res) => {
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Referrer-Policy', 'no-referrer');
      res.setHeader(
        'Content-Security-Policy',
        "default-src 'none'; img-src data:; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
      );
      const send = (status, data) => {
        if (res.headersSent || res.destroyed) return;
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(data));
      };
      const cancel = new globalThis.AbortController();
      res.once('close', () => cancel.abort());
      try {
        check(call && req.headers.host === new URL(origin).host, 'invalid-host', 403);
        check(!req.headers.origin || req.headers.origin === origin, 'invalid-origin', 403);
        const asset = assets.get(req.url);
        if (asset && req.method === 'GET') {
          const bytes = readFileSync(new URL(asset[1], import.meta.url));
          res.writeHead(200, { 'Content-Type': asset[0] + '; charset=utf-8' });
          return res.end(bytes);
        }
        const agent = req.url === '/mcp';
        const action = req.url.slice('/human/'.length);
        check(
          agent || (req.url.startsWith('/human/') && Object.hasOwn(web, action)),
          'not-found',
          404,
        );
        check(req.method === 'POST', 'post-required', 405);
        const role = agent ? 'agent' : 'human';
        const token = /^Bearer ([\w.-]{32,256})$/.exec(req.headers.authorization ?? '')?.[1];
        check(token, 'unauthorized', 401);
        authorize(role, token);
        const context = { role, token, signal: cancel.signal };
        const body = await readJson(req, req.headers['content-type']);
        if (agent) return await mcp(req, res, body, call, context);
        const parsed = z.strictObject(web[action]).safeParse(body);
        check(parsed.success, 'invalid-input');
        send(200, await call(context, action, parsed.data));
      } catch (e) {
        const error = failure(e);
        if (error.status === 401) res.setHeader('WWW-Authenticate', 'Bearer');
        send(error.status, { error: error.message });
      }
    },
  );
  server.maxConnections = 32;
  try {
    await new Promise((resolve, reject) =>
      server.once('error', reject).listen(port, '127.0.0.1', resolve),
    );
    origin = publicOrigin ?? 'https://127.0.0.1:' + server.address().port;
    check(
      new URL(origin).protocol === 'https:' && new URL(origin).origin === origin,
      'invalid-origin',
    );
    call = await createHost({ store, authorize, origin, inputs: { timeZone: 'UTC' }, now });
  } catch (e) {
    server.close();
    store.close();
    throw e;
  }
  return {
    origin,
    close: () =>
      new Promise((resolve) =>
        server.close(() => {
          store.close();
          resolve();
        }),
      ),
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.umask(0o077);
  const dir = process.argv[2];
  check(dir, 'pass-private-config-directory');
  const { origin } = await start({
    dbPath: dir + '/host.sqlite',
    secret: readFileSync(dir + '/store.key'),
    authorize: fileAccess(dir + '/access.json'),
    key: readFileSync(dir + '/tls.key'),
    cert: readFileSync(dir + '/tls.crt'),
    port: Number(process.env.PORT ?? 8443),
    publicOrigin: process.env.OEP_ORIGIN,
  });
  process.stdout.write(origin + '/mcp\n');
}
