// Exercise the actual isolated recheck, then change only the inputs to the
// final transaction. A concurrency refusal at launch cannot pass this test.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createHost } from './host.mjs';
import { openStore } from './store.mjs';

test('authorization, cancellation and version at commit', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'oep-commit-'));
  const path = join(dir, 'store.sqlite');
  const key = randomBytes(32);
  const store = openStore(path, key);
  const peer = openStore(path, key);
  const db = new DatabaseSync(path, { readOnly: true });
  t.after(() => {
    db.close();
    peer.close();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const snapshot = () => db.prepare('SELECT * FROM entries ORDER BY rowid').all();
  const agent = { role: 'agent' },
    human = { role: 'human' };
  const editor = { id: 'editor', owner: 'owner', create: true, scope: '*' };
  const author = { ...editor, id: 'assistant' };
  let user = editor,
    canPropose = true;
  const authorize = (role) => (role === 'human' ? user : author);
  authorize.active = (matches) => (canPropose && matches(author)) || matches(user);
  const opts = { authorize, origin: 'https://local.test', inputs: { timeZone: 'UTC' } };
  const other = await createHost({ ...opts, store: peer });
  const { artifactId, versionId } = await other(agent, 'create', {
    requestId: randomUUID(),
    kind: 'schedule',
  });
  const propose = async (name) => {
    const { proposalId } = await other(agent, 'prepare', {
      artifactId,
      versionId,
      requestId: randomUUID(),
      summary: name,
      operations: [
        {
          id: 'event.add',
          version: '1.0.0',
          input: { id: name, title: name, start: '2026-12-15', end: '2026-12-16', allDay: true },
        },
      ],
    });
    const { editor } = await other(agent, 'status', { artifactId, proposalId });
    const ticket = editor.split('#')[1];
    const { proof } = await other(human, 'view', { ticket });
    return { ticket, proof, versionId, requestId: randomUUID() };
  };
  const pending = await propose('first'),
    winner = await propose('second');
  async function rejectAtCommit(action, args, interrupt, message) {
    const abort = new globalThis.AbortController();
    let before;
    // Run the competing operation before BEGIN, never while holding a SQLite lock.
    const subject = await createHost({
      ...opts,
      store: {
        ...store,
        async atomic(fn) {
          await interrupt(abort);
          before = snapshot();
          return store.atomic(fn);
        },
      },
    });
    try {
      await assert.rejects(subject({ ...human, signal: abort.signal }, action, args), { message });
      assert.ok(before, 'final transaction was not reached');
      assert.deepEqual(snapshot(), before, 'no version, decision or receipt may leak');
    } finally {
      user = editor;
      canPropose = true;
    }
  }
  await t.test('human grant changes after recheck', () =>
    rejectAtCommit(
      'accept',
      pending,
      () => {
        user = { ...editor, scope: [artifactId] };
      },
      'access-changed',
    ),
  );
  await t.test('author loses access after recheck', () =>
    rejectAtCommit(
      'accept',
      pending,
      () => {
        canPropose = false;
      },
      'not-pending',
    ),
  );
  await t.test('another connection commits first', () =>
    rejectAtCommit('accept', pending, () => other(human, 'accept', winner), 'stale-source'),
  );
  await t.test('cancelled Undo leaves the accepted version intact', async () => {
    const ticket = winner.ticket;
    const { head, proof } = await other(human, 'view', { ticket });
    assert.equal(head.reason, 'accept');
    const args = { ticket, proof, versionId: head.versionId, requestId: randomUUID() };
    await rejectAtCommit('undo', args, (abort) => abort.abort(), 'cancelled');
    assert.equal((await other(human, 'undo', args)).action, 'undo');
  });
});
