/* global AbortController */
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import {
  anthropicConnection,
  createDesignAi,
  designAiConnection,
  recordedConnection,
} from '../dev/design-ai-host.mjs';
import { designAiRequest } from '../dev/design-ai-prompts.mjs';

const proposeInput = {
  objective: { metric: 'mass', sense: 'minimize' },
  constraints: [{ id: 'c-sf', metric: 'yield-safety-factor', bound: 'min', value: 2 }],
  variables: [{ parameterId: 't', name: '板厚', unit: 'mm', min: 3, max: 11 }],
  generations: [
    {
      id: 'G0',
      parent: null,
      values: [4],
      state: 'evaluated',
      verdict: 'fail',
      measures: { mass: 0.05, 'yield-safety-factor': 1 },
      unmet: ['c-sf'],
    },
  ],
  proposalsMade: 0,
};
const extractInput = {
  text: '荷重面に500 Nをかける。',
  roles: [{ role: 'load-face', words: ['荷重面'] }],
};

function call(service, { method = 'GET', path, body, headers = {}, remote = '127.0.0.1' }) {
  const req = Object.assign(Readable.from(body === undefined ? [] : [Buffer.from(body)]), {
    method,
    url: path,
    headers: { host: 'localhost:5173', ...headers },
    socket: { remoteAddress: remote },
  });
  return new Promise((resolve) => {
    const res = Object.assign(new EventEmitter(), {
      writableEnded: false,
      writeHead(status) {
        this.status = status;
      },
      end(text) {
        this.writableEnded = true;
        resolve({ status: this.status, body: JSON.parse(text) });
      },
    });
    void service.handle(req, res, () => resolve({ next: true }));
  });
}
const post = (service, body, extra = {}) =>
  call(service, {
    method: 'POST',
    path: '/__design-ai/complete',
    body: typeof body === 'string' ? body : JSON.stringify(body),
    headers: { origin: 'http://localhost:5173', 'content-type': 'application/json' },
    ...extra,
  });

test('design AI Host: without a configured provider the service says so and calls nothing', async () => {
  assert.deepEqual(await designAiConnection({}), { reason: 'not-configured' });
  assert.deepEqual(await designAiConnection({ DESIGN_AI_PROVIDER: 'anthropic' }), {
    reason: 'no-key',
  });
  assert.deepEqual(await designAiConnection({ DESIGN_AI_PROVIDER: 'other' }), {
    reason: 'unknown-provider',
  });
  assert.deepEqual(await designAiConnection({ DESIGN_AI_PROVIDER: 'recorded' }), {
    reason: 'no-recording',
  });
  const service = createDesignAi({ connect: () => designAiConnection({}) });
  assert.deepEqual(await call(service, { path: '/__design-ai/status' }), {
    status: 200,
    body: { available: false, reason: 'not-configured' },
  });
  assert.deepEqual(await post(service, { task: 'propose', input: proposeInput }), {
    status: 503,
    body: { error: 'not-configured' },
  });
  assert.deepEqual(await call(service, { path: '/other' }), { next: true });
});

test('design AI Host: one connection answers both tasks and names what answered', async () => {
  const seen = [];
  const connection = {
    kind: 'ai',
    provider: 'test',
    model: 'model-a',
    async complete(request) {
      seen.push(request);
      return { answer: request.task };
    },
  };
  const service = createDesignAi({ connect: () => ({ connection }) });
  assert.deepEqual((await call(service, { path: '/__design-ai/status' })).body, {
    available: true,
    kind: 'ai',
    provider: 'test',
    model: 'model-a',
  });
  const proposed = await post(service, { task: 'propose', input: proposeInput });
  assert.deepEqual(proposed, {
    status: 200,
    body: { kind: 'ai', provider: 'test', model: 'model-a', output: { answer: 'propose' } },
  });
  const extracted = await post(service, { task: 'extract', input: extractInput });
  assert.equal(extracted.body.output.answer, 'extract');
  // The prompt is the server's: the model is told the data as JSON, and the schema names only
  // the record's own generations, variables and faces.
  assert.equal(seen.length, 2);
  assert.match(seen[0].system, /redesign step/);
  assert.deepEqual(seen[0].schema.properties.parent.enum, ['G0']);
  assert.deepEqual(seen[0].schema.properties.changes.items.properties.parameterId.enum, ['t']);
  assert.equal(JSON.parse(seen[0].user).generations[0].measures.mass, 0.05);
  assert.match(seen[1].system, /exact, contiguous substring/);
  assert.equal(JSON.parse(seen[1].user).requirementText, extractInput.text);
});

test('design AI Host: only a page of this server on this machine may ask, with bounded data', async () => {
  let calls = 0;
  const connection = {
    kind: 'ai',
    provider: 'test',
    model: 'm',
    complete: async () => (calls++, {}),
  };
  const service = createDesignAi({ connect: () => ({ connection }), maxCalls: 1, bodyBytes: 8000 });
  const body = { task: 'propose', input: proposeInput };
  const refused = [
    await post(service, body, {
      headers: { origin: 'http://elsewhere.example', 'content-type': 'application/json' },
    }),
    await post(service, body, { headers: { 'content-type': 'application/json' } }),
    await post(service, body, {
      headers: { origin: 'http://localhost:5173', 'content-type': 'text/plain' },
    }),
    await post(service, body, { remote: '192.168.1.20' }),
    await call(service, { path: '/__design-ai/status', remote: '192.168.1.20' }),
  ];
  // A page of another site whose name resolves to this machine (DNS rebinding): its Origin and
  // Host agree with each other, but the name is not this machine's.
  refused.push(
    await call(service, {
      method: 'POST',
      path: '/__design-ai/complete',
      body: JSON.stringify(body),
      headers: {
        host: 'rebound.example:5173',
        origin: 'http://rebound.example:5173',
        'content-type': 'application/json',
      },
    }),
    await call(service, { path: '/__design-ai/status', headers: { host: 'rebound.example:5173' } }),
  );
  assert.deepEqual(
    refused.map((r) => r.status),
    [403, 403, 403, 403, 403, 403, 403],
  );
  assert.equal((await post(service, '{')).status, 400);
  assert.equal((await post(service, { task: 'other', input: {} })).body.error, 'invalid-task');
  assert.equal(
    (await post(service, { task: 'extract', input: { text: 'x'.repeat(4001), roles: [] } })).body
      .error,
    'invalid-text',
  );
  assert.equal(
    (
      await post(service, {
        task: 'propose',
        input: { ...proposeInput, generations: [{ id: 'G0', values: [1, 2], state: 'x' }] },
      })
    ).body.error,
    'invalid-generations',
  );
  assert.equal((await post(service, 'x'.repeat(9000))).status, 413);
  assert.equal(calls, 0);
  assert.equal((await post(service, body)).status, 200);
  // The call limit of this server.
  assert.deepEqual(await post(service, body), { status: 429, body: { error: 'call-limit' } });
  assert.equal(calls, 1);
});

test('design AI Host: a failure of the provider leaves only a code', async () => {
  const service = createDesignAi({
    connect: () => ({
      connection: {
        kind: 'ai',
        provider: 'test',
        model: 'm',
        complete: async () => {
          throw Object.assign(Error('account acme: key sk-secret is invalid'), { status: 401 });
        },
      },
    }),
  });
  assert.deepEqual(await post(service, { task: 'propose', input: proposeInput }), {
    status: 502,
    body: { error: 'provider-failed', code: 'http-401' },
  });
});

test('design AI Host: a recording is replayed in order and is named as a recording', async () => {
  const connection = recordedConnection({
    name: 'bracket-demo',
    extract: [{ loads: [] }],
    propose: [{ parent: 'G0' }, { parent: 'G1' }],
  });
  assert.deepEqual(
    [connection.kind, connection.provider, connection.model],
    ['recorded', 'recorded', 'bracket-demo'],
  );
  const service = createDesignAi({ connect: () => ({ connection }) });
  assert.equal((await call(service, { path: '/__design-ai/status' })).body.kind, 'recorded');
  const at = (proposalsMade) =>
    post(service, { task: 'propose', input: { ...proposeInput, proposalsMade } });
  assert.deepEqual((await at(1)).body.output, { parent: 'G1' });
  assert.deepEqual((await at(0)).body.output, { parent: 'G0' });
  // Past its end the recording answers nothing; it is not an error of the service.
  assert.deepEqual((await at(2)).body.output, null);
  assert.equal((await post(service, { task: 'extract', input: extractInput })).status, 200);
  assert.equal((await post(service, { task: 'extract', input: extractInput })).body.output, null);
});

test('design AI Host: the Claude connection asks for the schema and takes only a finished answer', async () => {
  const asked = [];
  const answers = [
    { stop_reason: 'end_turn', parsed_output: { parent: 'G0' } },
    { stop_reason: 'refusal', parsed_output: null },
    { stop_reason: 'max_tokens', parsed_output: { parent: 'G0' } },
  ];
  const client = {
    messages: { parse: async (body, options) => (asked.push({ body, options }), answers.shift()) },
  };
  const connection = anthropicConnection({
    client,
    format: (schema) => ({ type: 'json_schema', schema }),
    model: 'claude-test',
  });
  const request = designAiRequest('propose', proposeInput);
  const signal = new AbortController().signal;
  assert.deepEqual(await connection.complete(request, signal), { parent: 'G0' });
  assert.equal(asked[0].body.model, 'claude-test');
  assert.equal(asked[0].body.system, request.system);
  assert.deepEqual(asked[0].body.messages, [{ role: 'user', content: request.user }]);
  assert.deepEqual(asked[0].body.output_config, {
    effort: 'medium',
    format: { type: 'json_schema', schema: request.schema },
  });
  assert.equal(asked[0].options.signal, signal);
  await assert.rejects(connection.complete(request), { code: 'refusal' });
  await assert.rejects(connection.complete(request), { code: 'max_tokens' });
});

test('tells the model why a generation is held or has no result, and nothing else of it', () => {
  const request = designAiRequest('propose', {
    ...proposeInput,
    generations: [
      ...proposeInput.generations,
      {
        id: 'G1',
        parent: 'G0',
        values: [7.25],
        state: 'held',
        hold: {
          reasons: ['convergence: max-von-mises changed 2.87% (limit 2%)', 'x'.repeat(500), 7],
          convergence: [
            { metric: 'max-von-mises', change: 0.0287, tolerance: 0.02, extra: 'dropped' },
            { metric: 'max-displacement', change: 'bad', tolerance: 0.02 },
            { metric: 'no-tolerance' },
          ],
          reference: { 'max-von-mises': 83.6, note: 'dropped' },
          secret: 'dropped',
        },
      },
      {
        id: 'G2',
        parent: 'G0',
        values: [9],
        state: 'failed',
        failure: { status: 'solve-failed', reasons: ['mesh-quality'], secret: 'dropped' },
      },
    ],
  });
  assert.equal(request.ok, true);
  const told = JSON.parse(request.user).generations;
  assert.deepEqual(told[1], {
    id: 'G1',
    parent: 'G0',
    values: [7.25],
    state: 'held',
    hold: {
      reasons: ['convergence: max-von-mises changed 2.87% (limit 2%)'],
      convergence: [
        { metric: 'max-von-mises', change: 0.0287, tolerance: 0.02 },
        { metric: 'max-displacement', change: null, tolerance: 0.02 },
      ],
      reference: { 'max-von-mises': 83.6 },
    },
  });
  assert.deepEqual(told[2], {
    id: 'G2',
    parent: 'G0',
    values: [9],
    state: 'failed',
    failure: { status: 'solve-failed', reasons: ['mesh-quality'] },
  });
  assert.equal(request.user.includes('dropped'), false);
  // The system text names the fields it is given and has no dimensions of any example in it.
  assert.match(request.system, /hold\.convergence/);
  assert.match(request.system, /failure\.status/);
  // #395: the limit of an evaluated result goes with it, as short texts only.
  const note = 'peak-not-refined: element size at the stress peak 2.12 → 2.12 mm';
  const noted = designAiRequest('propose', {
    ...proposeInput,
    generations: [{ ...proposeInput.generations[0], notes: [note, 7, 'x'.repeat(500)] }],
  });
  assert.deepEqual(JSON.parse(noted.user).generations[0].notes, [note]);
  assert.equal('notes' in told[0], false);
  assert.match(request.system, /peak-not-refined/);
  assert.match(request.system, /peak-at-sharp-edge/);
  // A hold of judgement 2 reaches the model with every reason of the run, as the record has them.
  const reasons = [
    'convergence: max-von-mises changed 21.10% (limit 2%)',
    'peak-moved: the stress peak moved 3.05 mm (element size 2.23 mm)',
    'peak-at-sharp-edge: 0.39 mm from a 270° re-entrant edge (element size 1.26 mm)',
    'mesh-too-large: level 2 has 40000 nodes, 25000 elements (limit 30000 nodes, 20000 elements)',
  ];
  const held = designAiRequest('propose', {
    ...proposeInput,
    generations: [
      {
        id: 'G0',
        parent: null,
        values: [4],
        state: 'held',
        hold: {
          reasons,
          convergence: [{ metric: 'max-von-mises', change: 0.211, tolerance: 0.02 }],
          reference: { 'max-von-mises': 339.2, 'yield-safety-factor': 0.8 },
        },
      },
    ],
  });
  assert.equal(held.ok, true);
  const g0 = JSON.parse(held.user).generations[0];
  assert.deepEqual(g0.hold.reasons, reasons);
  assert.deepEqual(g0.hold.reference, { 'max-von-mises': 339.2 });
  assert.equal('verdict' in g0 || 'measures' in g0, false);
  assert.match(held.system, /peak-moved/);
  assert.match(held.system, /mesh-too-large/);
  // #447: a hold for the analysis method is told apart, with no further proposal for it.
  assert.match(held.system, /judgement-unsupported/);
  assert.match(held.system, /held generation has no verdict/);
});
