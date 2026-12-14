// Per-request staging only. The guarded D1 batch is the sole publication point.
import { Buffer } from 'node:buffer';
import { check } from '../failure.mjs';

function stage(store, user, snapshot) {
  const { owner } = user;
  const reads = new Set();
  const proposals = [];
  const writes = [];
  const { sign } = store;
  for (const { collection, id, body, tag } of snapshot.entries) {
    check(sign('entry', owner, collection, id, body) === tag, 'invalid-record', 409);
    const value = JSON.parse(body);
    if (collection === 'head') {
      const current = snapshot.artifacts.find((a) => a.id === id);
      // Revoked ownership removes access even while old signed entries remain.
      if (!current) continue;
      check(current.head === value.sequence, 'invalid-record', 409);
      delete value.sequence;
    }
    store.put(owner, collection, id, value);
    if (collection === 'proposal') {
      proposals.push({ key: id, ...value });
    }
  }
  function live(g) {
    return (
      g.owner === owner &&
      g.identityEpoch === user.identityEpoch &&
      g.productEpoch === user.productEpoch &&
      (g.role === 'agent'
        ? g.prepare &&
          snapshot.grants.some(({ id, expires }) => id === g.id && expires > Date.now())
        : g.expires > Date.now() && user.role === 'human' && user.id === g.id)
    );
  }
  function authorize(role) {
    check(role === user.role && user.expires > Date.now(), 'unauthorized', 401);
    return user;
  }
  authorize.scopedCreate = true;
  authorize.active = (matches) =>
    proposals.some(({ sourceGrant: g }) => g && live(g) && matches(g));
  const local = {
    ...store,
    get(subject, collection, id) {
      const row = store.get(subject, collection, id);
      if (row) reads.add(collection + ':' + id);
      return row;
    },
    put(subject, collection, id, value) {
      check(subject === owner, 'wrong-owner', 403);
      if (collection === 'proposal' && value.status === 'pending') {
        value = { ...value, sourceGrant: user };
        // The first proposal must see its own staged grant under the same
        // live() checks as subsequent status reads. Publication still guards it.
        proposals.push({ key: id, ...value });
      }
      if (collection === 'head') {
        const sequence = (snapshot.artifacts.find((a) => a.id === id)?.head ?? 0) + 1;
        value = { ...value, sequence };
      }
      const body = JSON.stringify(value);
      writes.push({ collection, id, body, tag: sign('entry', owner, collection, id, body) });
      store.put(owner, collection, id, value);
    },
  };
  function plan(action, args, id) {
    const create = action === 'create';
    const base = snapshot.artifacts.find((a) => a.id === id)?.head;
    check(create || (Number.isSafeInteger(base) && user.scope.includes(id)), 'access-changed', 403);
    const decision = ['accept', 'save', 'reject', 'undo'].includes(action);
    let author, until;
    if (decision) {
      // The Host already verified the link MAC, proposal, proof and fixed version.
      const [, pid, expires] = JSON.parse(
        Buffer.from(args.ticket.split('.')[0], 'base64url').toString(),
      );
      until = expires;
      const own =
        action === 'save' ||
        (action === 'undo' && store.get(owner, 'version', args.versionId)?.reason === 'save');
      if (own) check(!pid && user.role === 'human', 'invalid-history', 409);
      else {
        const prior = proposals.find(
          (p) =>
            p.id === id &&
            (action === 'undo' ? p.decision?.versionId === args.versionId : p.key === pid),
        );
        check(prior, 'invalid-history', 409);
        reads.add('proposal:' + prior.key);

        if (action === 'undo') {
          check(prior.status === 'accepted' && (!pid || prior.key === pid), 'invalid-history', 409);
        } else {
          author = prior.sourceGrant;
          check(
            author && live(author) && sign('grant', author) === prior.grant,
            'not-pending',
            409,
          );
          until = Math.min(prior.expires, expires);
        }
      }
    }
    const expected = snapshot.entries.filter((e) => reads.has(e.collection + ':' + e.id));
    const added = writes.filter(
      (w) => !expected.some((e) => w.collection === e.collection && w.id === e.id),
    );
    check(snapshot.entries.length + added.length <= 4096, 'trial-storage-limit', 413);
    return {
      user,
      author,
      action,
      id,
      base,
      until,
      revision: snapshot.revision,
      request: args.requestId,
      writes,
      expected,
    };
  }
  return { store: local, authorize, writes, plan };
}

export function stageRequests({
  openStore,
  createHost,
  call,
  secret,
  origin,
  inputs,
  beforePublish,
}) {
  return async (user, action, args, signal) => {
    const snapshot = await call('snapshot', {}, 200, user.owner);
    const memory = openStore(':memory:', secret);
    try {
      const staging = stage(memory, user, snapshot);
      const host = await createHost({
        store: staging.store,
        authorize: staging.authorize,
        origin,
        inputs,
      });
      const result = await host({ role: user.role, signal }, action, args);
      if (staging.writes.length) {
        const plan = staging.plan(action, args, result.artifactId);
        await beforePublish?.(action);
        check(!signal?.aborted, 'cancelled', 409);
        const outcome = await call('publish', plan, 200, user.owner);
        check(outcome.saved, 'access-or-version-changed', 409);
      }
      return result;
    } finally {
      memory.close();
    }
  };
}
