import { classFor } from '../../templates.mjs';
import { submit, jobStatus } from './jobs/async.mjs';
import { bodies } from './bodies.mjs';
import { createHmac } from 'node:crypto';
import { contentHash } from '@editor-platform/artifact-core';
import { matchesPrepared } from '@editor-platform/artifact-kinds/operations';
import { stageRequests } from '../stage.mjs';
import { hostRuntime, stagingLimit } from '../../host-runtime.mjs';
import { check } from '../../failure.mjs';
import { snapshot, publish } from '../publication.mjs';
import { unavailable } from '../oauth-storage.mjs';
import { catalog } from 'oep:catalog';
import { admission } from './jobs/limits.mjs';
import { executor } from './executor.mjs';

// Ephemeral staging only. Persistent bytes, ownership and the commit guard live in D1.
function signer(secret) {
  return (...data) => createHmac('sha256', secret).update(JSON.stringify(data)).digest('base64url');
}
function memory(_, secret) {
  const entries = new Map();
  const key = (subject, collection, id) => JSON.stringify([subject, collection, id]);
  return {
    sign: signer(secret),
    get: (...args) => entries.get(key(...args)),
    put: (owner, collection, id, value) => entries.set(key(owner, collection, id), value),
    page(owner, collection, offset, scope) {
      return [...entries]
        .filter(([k]) => {
          const [s, c, id] = JSON.parse(k);
          return owner === s && collection === c && (scope === '*' || scope.includes(id));
        })
        .slice(offset, offset + 21)
        .map(([key, v]) =>
          collection === 'proposal' ? { ...v, proposalId: JSON.parse(key)[2] } : v,
        );
    },
    atomic: (fn) => fn(),
    close: () => entries.clear(),
  };
}
const sdk = {
  operationsOf: (kind) => catalog[kind]?.operations ?? [],
  writableOf: (kind) => catalog[kind]?.writable ?? [],
};
export function dispatch(store, subject, background = false) {
  const env = store.env;
  const sign = signer(env.STORE_KEY);
  const bodyStore = bodies(env, subject, sign);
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
        outputLimit: stagingLimit,
        ownerEditor: true,
        loadBody: bodyStore.load,
        contentHash,
        matchesPrepared,
        isolated: jobs.execute,
      }),
    async call(action, args, status, owner) {
      check(subject === owner, 'unauthorized', 401);
      if (action === 'publish') {
        const upload = bodyStore.plan(args);
        await jobs.authorize(args);
        await upload();
      }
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
  return async (user, action, args, signal) => {
    if (action === 'status' && args.jobId) return jobStatus(store.ctx.storage, user, args.jobId);
    if (!background && user.role === 'agent' && (action === 'prepare' || action === 'create')) {
      let kind = args.kind;
      if (action === 'prepare') {
        check(user.scope.includes(args.artifactId), 'not-found', 404);
        const head = await env.DB.prepare(
          "SELECT body,tag FROM host_entry WHERE owner=? AND collection='head' AND id=?",
        )
          .bind(subject, args.artifactId)
          .first();
        check(
          head && sign('entry', subject, 'head', args.artifactId, head.body) === head.tag,
          'not-found',
          404,
        );
        kind = JSON.parse(head.body).kind;
      }
      if (classFor(kind) === 'heavy') return submit(store.ctx.storage, user, action, args);
    }
    if (action === 'create') admission({ task: 'create', kind: args.kind });
    return request(user, action, args, signal);
  };
}
