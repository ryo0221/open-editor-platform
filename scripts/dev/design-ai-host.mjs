/* global structuredClone, AbortController */
import { Buffer } from 'node:buffer';
import { readFile } from 'node:fs/promises';
import process from 'node:process';
import { URL } from 'node:url';
import { designAiRequest } from './design-ai-prompts.mjs';

// The design AI Host of the Playground (docs/autonomous-design/execution-design.md §6.2, U1).
// The dev server calls a model for the two places the autonomous design uses one: reading the
// requirement text (`extract`) and proposing the next dimensions (`propose`). Both go through
// the one connection made here. The model and its key come from the server's environment and
// never reach the browser; the browser sends a task with its data and gets JSON back, which the
// editor checks as untrusted (`parseRequirementDraft`, `validateProposal`).
//
//   DESIGN_AI_PROVIDER   anthropic | recorded   (unset: no service; the editor says so)
//   DESIGN_AI_MODEL      the model id of the provider (anthropic: default claude-opus-5-6)
//   ANTHROPIC_API_KEY    the key of the anthropic provider, read by its SDK on the server
//   DESIGN_AI_RECORDED   recorded: a JSON file { name, extract: [...], propose: [...] }
//   DESIGN_AI_MAX_CALLS  model calls this server may make before it refuses (default 200)
//
// A static build has no such service: the status request finds nothing and the editor offers
// the rule-based ways only.
export const designAiEndpoint = '/__design-ai';

const json = (res, status, value) => {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(value));
};

/**
 * A connection that calls no model: it answers from a saved file, in order (`propose` by the
 * number of proposals made so far, so a replay of the same record gives the same answers). It
 * says `recorded` wherever the service is named, so a replay is never shown as an AI's answer.
 */
export function recordedConnection(recording) {
  const list = (v) => (Array.isArray(v) ? v : []);
  const name = typeof recording?.name === 'string' ? recording.name.slice(0, 80) : 'recording';
  let extracted = 0;
  return {
    kind: 'recorded',
    provider: 'recorded',
    model: name,
    async complete({ task, input }) {
      const answers = list(recording?.[task]);
      const at = task === 'propose' ? Number(input?.proposalsMade) || 0 : extracted++;
      // Past its end a recording has no answer: the editor reads that as no proposal.
      if (at >= answers.length) return null;
      return structuredClone(answers[at]);
    },
  };
}

/**
 * The connection to Claude through the official SDK. `client` is an `Anthropic` instance and
 * `format` the SDK's `jsonSchemaOutputFormat`; the key stays inside the client.
 */
export function anthropicConnection({ client, format, model, effort = 'medium' }) {
  return {
    kind: 'ai',
    provider: 'anthropic',
    model,
    async complete({ system, user, schema }, signal) {
      const response = await client.messages.parse(
        {
          model,
          max_tokens: 16000,
          system,
          messages: [{ role: 'user', content: user }],
          output_config: { effort, format: format(schema) },
        },
        { signal },
      );
      // A refusal, a cut-off answer or one the schema could not hold is no answer: nothing of
      // it is passed on, and no other model is tried in its place.
      if (response.stop_reason !== 'end_turn' || response.parsed_output == null)
        throw Object.assign(Error('no-answer'), { code: String(response.stop_reason) });
      return response.parsed_output;
    },
  };
}

/** The connection the environment asks for, or why there is none. */
export async function designAiConnection(env = process.env) {
  const provider = env.DESIGN_AI_PROVIDER;
  if (!provider) return { reason: 'not-configured' };
  if (provider === 'recorded') {
    if (!env.DESIGN_AI_RECORDED) return { reason: 'no-recording' };
    try {
      return {
        connection: recordedConnection(JSON.parse(await readFile(env.DESIGN_AI_RECORDED, 'utf8'))),
      };
    } catch {
      return { reason: 'no-recording' };
    }
  }
  if (provider === 'anthropic') {
    if (!env.ANTHROPIC_API_KEY && !env.ANTHROPIC_AUTH_TOKEN) return { reason: 'no-key' };
    try {
      const { default: Anthropic } = await import('@anthropic-ai/sdk');
      const { jsonSchemaOutputFormat } = await import('@anthropic-ai/sdk/helpers/json-schema');
      return {
        connection: anthropicConnection({
          client: new Anthropic(),
          format: jsonSchemaOutputFormat,
          model: env.DESIGN_AI_MODEL || 'claude-opus-5-6',
          ...(env.DESIGN_AI_EFFORT ? { effort: env.DESIGN_AI_EFFORT } : {}),
        }),
      };
    } catch {
      return { reason: 'no-sdk' };
    }
  }
  return { reason: 'unknown-provider' };
}

/**
 * The service's request handler. `connect` gives the connection (made on first use, so a server
 * that never serves a design starts nothing).
 */
export function createDesignAi({
  connect,
  maxCalls = 200,
  bodyBytes = 200_000,
  hosts = ['localhost', '127.0.0.1', '[::1]'],
}) {
  let made;
  let calls = 0;
  let busy = 0;
  const connection = () => (made ??= Promise.resolve(connect()));
  const handle = async (req, res, next) => {
    let url;
    try {
      url = new URL(req.url ?? '/', 'http://localhost');
    } catch {
      return next();
    }
    if (!url.pathname.startsWith(`${designAiEndpoint}/`)) return next();
    // Only a page of this server, opened on this machine, may spend the key: the dev server
    // may listen on every interface.
    const origin = req.headers.origin;
    // The name the page was opened under must be this machine's own: a page of another site
    // whose name was made to resolve here (DNS rebinding) has that site's name as its Host.
    let hostname;
    try {
      hostname = new URL(`http://${req.headers.host}`).hostname;
    } catch {
      hostname = '';
    }
    if (!hosts.includes(hostname)) return json(res, 403, { error: 'origin' });
    if (
      (origin &&
        origin !== `http://${req.headers.host}` &&
        origin !== `https://${req.headers.host}`) ||
      !['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket?.remoteAddress)
    )
      return json(res, 403, { error: 'origin' });
    const what = url.pathname.slice(designAiEndpoint.length + 1);
    const { connection: c, reason } = await connection();
    if (what === 'status' && req.method === 'GET')
      return json(
        res,
        200,
        c
          ? { available: true, kind: c.kind, provider: c.provider, model: c.model }
          : { available: false, reason },
      );
    if (what !== 'complete' || req.method !== 'POST') return json(res, 404, { error: 'not-found' });
    if (!origin || !String(req.headers['content-type']).startsWith('application/json'))
      return json(res, 403, { error: 'origin' });
    if (!c) return json(res, 503, { error: reason });
    let body;
    try {
      const chunks = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > bodyBytes) return json(res, 413, { error: 'too-large' });
        chunks.push(chunk);
      }
      body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch {
      return json(res, 400, { error: 'json' });
    }
    const request = designAiRequest(body?.task, body?.input);
    if (!request.ok) return json(res, 400, { error: `invalid-${request.reason}` });
    if (busy) return json(res, 429, { error: 'busy' });
    if (calls >= maxCalls) return json(res, 429, { error: 'call-limit' });
    const controller = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) controller.abort();
    });
    busy++;
    calls++;
    try {
      const output = await c.complete(
        { ...request, task: body.task, input: body.input },
        controller.signal,
      );
      json(res, 200, { kind: c.kind, provider: c.provider, model: c.model, output });
    } catch (e) {
      // The provider's message can name the account: only a short code leaves the server.
      const code =
        typeof e?.code === 'string'
          ? e.code
          : typeof e?.status === 'number'
            ? `http-${e.status}`
            : 'error';
      if (!res.writableEnded) json(res, 502, { error: 'provider-failed', code: code.slice(0, 60) });
    } finally {
      busy--;
    }
  };
  return { handle };
}

/** The Vite plugin: the service on the dev server only. */
export function designAiHost({ env = process.env } = {}) {
  return {
    name: 'design-ai-host',
    configureServer(server) {
      const service = createDesignAi({
        connect: () => designAiConnection(env),
        maxCalls: Number(env.DESIGN_AI_MAX_CALLS) || 200,
      });
      server.middlewares.use((req, res, next) => void service.handle(req, res, next));
    },
  };
}
