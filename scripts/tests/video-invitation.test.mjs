/* global fetch */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'vite';

test('only a direct Video invitation defers the development library', async (t) => {
  const server = await createServer({
    configFile: 'vite.config.ts',
    logLevel: 'error',
    server: { host: '127.0.0.1', port: 0, preTransformRequests: false },
  });
  t.after(() => server.close());
  await server.listen();
  const origin = `http://127.0.0.1:${server.httpServer.address().port}`;
  for (const [query, invited] of [
    ['', false],
    ['?shared=demo', false],
    ['?videoCollaboration=', false],
    ['?videoCollaboration=new', true],
    ['?actor=B&videoCollaboration=video-123', true],
    ['?privateEditor=video-v2-review&videoCollaboration=new', false],
  ]) {
    const res = await fetch(origin + '/' + query);
    assert.equal(res.status, 200, query);
    const html = await res.text();
    assert.equal(html.includes('src="/src/main.tsx"'), !invited, query);
    assert.equal(html.includes('src="/src/video-collaboration/invitation.tsx"'), invited, query);
  }
});
