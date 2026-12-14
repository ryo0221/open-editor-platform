import { createHmac } from 'node:crypto';
import { contentHash } from '@editor-platform/artifact-core';
import { matchesPrepared } from '@editor-platform/artifact-kinds/operations';
import { stageRequests } from '../stage.mjs';
import { hostRuntime } from '../../host-runtime.mjs';
import { check } from '../../failure.mjs';
import { snapshot, publish } from '../publication.mjs';
import { unavailable } from '../oauth-storage.mjs';
import { catalog } from 'oep:catalog';
import { admission } from './jobs/limits.mjs';
import { executor } from './executor.mjs';

// Ephemeral staging only. Persistent bytes, ownership and the commit guard live in D1.
function memory(_, secret) {
  const entries = new Map();
  const key = (subject, collection, id) => JSON.stringify([subject, collection, id]);
  return {
    sign: (...data) =>
      createHmac('sha256', secret).update(JSON.stringify(data)).digest('base64url'),
    get: (...args) => entries.get(key(...args)),
    put: (owner, collection, id, value) => entries.set(key(owner, collection, id), value),
    page(owner, collection, offset, scope) {
      return [...entries]
        .filter(([k]) => {
          const [s, c, id] = JSON.parse(k);
          return owner === s && collection === c && scope.includes(id);
        })
        .slice(offset, offset + 21)
        .map(([, v]) => v);
    },
    atomic: (fn) => fn(),
    close: () => entries.clear(),
  };
}
const sdk = {
  operationsOf: (kind) => catalog[kind]?.operations ?? [],
  writableOf: (kind) => catalog[kind]?.writable ?? [],
};
export function dispatch(store, subject) {
  const env = store.env;
  const jobs = executor(env.SLOTS, subject);
  const request = stageRequests({
    secret: env.STORE_KEY,
    origin: env.WEB_ORIGIN,
    inputs: { timeZone: 'UTC' },
    openStore: memory,
    createHost: (options) =>
      hostRuntime({
        ...options,
        sdk,
        contentHash,
        matchesPrepared,
        isolated: jobs.execute,
      }),
    async call(action, args, status, owner) {
      check(subject === owner, 'unauthorized', 401);
      if (action === 'publish') await jobs.authorize(args);
      const value = await store.guarded(subject, async () => {
        const grants = await store.proposalDeadlines(subject);
        if (action === 'snapshot') return snapshot(env.DB, subject, grants);
        check(action === 'publish', 'invalid-action');
        return publish(env.DB, subject, args, grants.get(args.author?.id));
      });
      check(value !== unavailable, 'revocation-pending', 503);
      return value;
    },
  });
  return (user, action, args, signal) => {
    if (action === 'create') admission({ task: 'create', kind: args.kind });
    return request(user, action, args, signal);
  };
}
