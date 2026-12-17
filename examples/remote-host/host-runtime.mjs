import { artifactStates } from './artifact-state.mjs';
import { Buffer } from 'node:buffer';
import { randomUUID } from 'node:crypto';
import { check } from './failure.mjs';
import { catalog, templates, classFor } from './templates.mjs';
export { templates };
const source = ({ artifactId, versionId, contentHash, content }) => ({
  base: { artifactId, versionId, contentHash },
  content,
});
const metadata = ({
  artifactId,
  versionId,
  parentVersionId,
  contentHash,
  createdAt,
  createdBy,
  reason,
}) => ({ artifactId, versionId, parentVersionId, contentHash, createdAt, createdBy, reason });
export const stagingLimit = 6 * 1024 * 1024;
export function bounded(data, limit = 256 * 1024) {
  check(Buffer.byteLength(JSON.stringify(data)) <= limit, 'resource-limit:output', 413);
  return data;
}
export function hostRuntime({
  sdk,
  entries = catalog,
  loadBody = (row) => row,
  outputLimit,
  ownerEditor = false,
  contentHash,
  matchesPrepared,
  isolated,
  store,
  authorize,
  origin,
  inputs,
  now = Date.now,
}) {
  // Only trusted Host configuration can add a review dependency. A verifier
  // without its identity would let a proof survive a change of distribution.
  for (const entry of entries) {
    if (entry.kind === 'cad')
      check(entry.jobClass === 'heavy' && entry.reviewKey, 'invalid-review-configuration');
    if (entry.reviewKey !== undefined || entry.verifyResult !== undefined)
      check(
        typeof entry.reviewKey === 'string' &&
          entry.reviewKey.length > 0 &&
          typeof entry.verifyResult === 'function',
        'invalid-review-configuration',
      );
  }
  const fit = (data) => bounded(data, outputLimit);
  const kinds = entries.map(({ kind }) => kind).filter((kind) => sdk.operationsOf(kind).length);
  const describe = (kind) => {
    check(kinds.includes(kind), 'unsupported-template');
    return {
      kind,
      jobClass: classFor(kind, entries),
      operations: sdk.operationsOf(kind),
      writable: sdk.writableOf(kind),
    };
  };
  function link(owner, id, proposalId, fixed) {
    const until = now() + 300_000;
    const body = Buffer.from(
      JSON.stringify([id, proposalId, until, ...(fixed ? [fixed] : [])]),
    ).toString('base64url');
    return origin + '/review#' + body + '.' + store.sign('link', owner, body);
  }
  function scope(user, id) {
    check(user.scope === '*' || user.scope.includes(id), 'not-found', 404);
  }
  function head(user, id) {
    scope(user, id);
    const row = store.get(user.owner, 'head', id);
    check(row, 'not-found', 404);
    return row;
  }
  function version(owner, id, versionId) {
    const v = store.get(owner, 'version', versionId);
    check(v?.artifactId === id, 'not-found', 404);
    return v;
  }
  function proposal(owner, id, pid) {
    const p = store.get(owner, 'proposal', pid);
    check(p?.id === id, 'not-found', 404);
    return p;
  }
  function state(p, h) {
    if (p.status !== 'pending') return p.status;
    if (p.base !== h.versionId) return 'stale';
    if (now() >= p.expires) return 'expired';
    if (!authorize.active((g) => store.sign('grant', g) === p.grant)) return 'revoked';
    return 'pending';
  }
  function publish(owner, kind, v) {
    store.put(owner, 'version', v.versionId, v);
    store.put(owner, 'head', v.artifactId, { kind, ...metadata(v) });
  }
  // Each request uses the credential again at the commit boundary, including retries.
  return async function call(context, action, args) {
    const { role, token, signal } = context;
    const user = authorize(role, token);
    const { owner } = user;
    const actor = role + '/' + user.id;
    const fresh = () => {
      check(!signal?.aborted, 'cancelled', 409);
      check(store.sign(authorize(role, token)) === store.sign(user), 'access-changed', 403);
    };
    const run = async (job) => {
      const reply = await isolated(owner, { ...job, inputs, actor }, signal, args.requestId);
      fresh();
      return reply;
    };
    if (action === 'catalog') return { kinds, ...(args.kind ? describe(args.kind) : {}) };
    let labels;
    const states = () =>
      (labels ??= artifactStates(store, owner, state, link, role === 'human' ? null : actor));
    if (action === 'list') {
      const offset = args.offset ?? 0;
      const page = store.page(owner, 'head', offset, user.scope);
      return {
        items: page.slice(0, 20).map((h) => ({ ...h, display: states().summary(h) })),
        next: page.length === 21 ? offset + 20 : null,
      };
    }
    let { artifactId: id, proposalId: pid } = args;
    const human = role === 'human';
    let pinned;
    if (['view', 'save', 'accept', 'reject', 'undo'].includes(action)) {
      check(human, 'human-only', 403);
      const [body, signature] = args.ticket.split('.');
      check(signature === store.sign('link', owner, body), 'invalid-link', 403);
      const [target, proposalKey, until, fixed] = JSON.parse(
        Buffer.from(body, 'base64url').toString('utf8'),
      );
      check(now() < until, 'expired-link', 403);
      if (fixed !== undefined) {
        check(action === 'view', 'read-only-link', 403);
        pinned = fixed;
      }
      id = target;
      pid = proposalKey;
    }
    const h = action === 'create' ? null : head(user, id);
    const entry = entries.find(({ kind }) => kind === (h?.kind ?? args.kind));
    const proof = (p) =>
      store.sign(
        'review',
        actor,
        args.ticket,
        h,
        p,
        ...(entry?.reviewKey ? [entry.reviewKey] : []),
      );
    const currentMeta = h && version(owner, id, h.versionId);
    const current =
      currentMeta &&
      !['history', 'status'].includes(action) &&
      !pinned &&
      !(action === 'read' && args.versionId)
        ? await loadBody(currentMeta)
        : currentMeta;
    if (action === 'read') {
      const v = args.versionId ? await loadBody(version(owner, id, args.versionId)) : current;
      const display = states().summary(h, v);
      const latest = display.pending.latest;
      const result = fit({
        kind: h.kind,
        display,
        version: v,
        editor: link(owner, id, null),
        ...(ownerEditor ? { editEditor: link(owner, id, null) } : {}),
        openEditor: link(owner, id, null, v.versionId),
      });
      if (args.canvas && latest?.author === actor && latest.base === v.versionId) {
        const p = await loadBody(proposal(owner, id, latest.proposalId));
        try {
          return fit({
            ...result,
            canvas: { kind: h.kind, content: v.content, preview: p.prepared.result },
          });
        } catch (e) {
          if (e.message !== 'resource-limit:output') throw e;
        }
      }
      return result;
    }
    if (action === 'history') {
      const items = [];
      let v = args.versionId ? version(owner, id, args.versionId) : current;
      while (v && items.length < 20) {
        items.push(metadata(v));
        v = v.parentVersionId ? version(owner, id, v.parentVersionId) : null;
      }
      return { items, next: v?.versionId ?? null };
    }
    if (action === 'status' || action === 'view') {
      const row = pid ? proposal(owner, id, pid) : null;
      // Do not fetch or serialize another delegation's proposal. Only the
      // signed-in owner may resolve an artifact-only handoff to a review.
      if (action === 'status' && row && row.actor !== actor) {
        return fit({
          display: states().summary(h),
          editor: link(owner, id, null),
          ...(args.canvas ? { canvas: null } : {}),
        });
      }
      const p = row ? await loadBody(row) : null;
      const review = p
        ? {
            ...states().describe(p, h),
            proposalId: pid,
            status: state(p, h),
            author: p.actor,
            summary: p.summary,
            base: p.base,
            expires: p.expires,
            diff: p.prepared.diff,
            decision: p.decision,
            currentVersionId: h.versionId,
            ...(p.status === 'accepted' ? { atHead: p.decision.versionId === h.versionId } : {}),
          }
        : null;
      if (action === 'status') {
        const status = fit({
          display: states().summary(h),
          ...review,
          editor: link(owner, id, pid),
          ...(ownerEditor ? { editEditor: link(owner, id, null) } : {}),
          openEditor: link(owner, id, pid, p.base),
        });
        // Only the trusted transport sets this flag after capability negotiation.
        // Read the proposal and its actual base under the same authorization snapshot.
        if (args.canvas !== true) return status;
        const base = await loadBody(version(owner, id, p.base));
        const canvas = {
          kind: h.kind,
          content: base.content,
          preview: p.prepared.result,
          display: states().summary(h, base),
        };
        try {
          return fit({ ...status, canvas });
        } catch (error) {
          if (error.message !== 'resource-limit:output') throw error;
          return status;
        }
      }
      const viewed = pinned ? await loadBody(version(owner, id, pinned)) : current;
      const display = states().summary(h, viewed);
      const latest = display.pending.latest;
      const hint =
        !p && latest?.base === viewed.versionId
          ? await loadBody(proposal(owner, id, latest.proposalId))
          : null;
      const preview = (p ?? hint)?.prepared.result;
      const pendingDiff = hint?.prepared.diff;
      if (pinned) {
        check(!p || p.base === pinned, 'invalid-link', 403);
        const v = viewed;
        return fit({
          readOnly: true,
          head: { kind: h.kind, ...metadata(v) },
          content: v.content,
          review,
          display,
          preview,
          pendingDiff,
        });
      }
      const undoVersion =
        ((h.reason === 'save' && !p) || h.reason === 'accept') &&
        (!p || p.decision?.versionId === h.versionId)
          ? h.parentVersionId
          : undefined;
      return fit({
        head: h,
        content: current.content,
        review,
        undoVersion,
        display,
        preview,
        pendingDiff,
        ...describe(h.kind),
        proof: proof(p),
      });
    }
    const { requestId } = args;
    check(requestId, 'missing-request-id');
    const retry = store.sign('request', actor, requestId);
    const fingerprint = store.sign('input', action, args);
    function previous() {
      const receipt = store.get(owner, 'receipt', retry);
      if (!receipt) return;
      check(receipt.fingerprint === fingerprint, 'request-conflict', 409);
      scope(user, receipt.response.artifactId);
      return receipt.response;
    }
    function commit(fn) {
      return store.atomic(() => {
        fresh();
        const prior = previous();
        if (prior) return prior;
        if (h) check(head(user, id).versionId === h.versionId, 'stale-source', 409);
        const response = fit(fn());
        store.put(owner, 'receipt', retry, { fingerprint, response });
        return response;
      });
    }
    if (action === 'create')
      check(
        user.create && (user.scope === '*' || authorize.scopedCreate === true),
        'forbidden',
        403,
      );
    const prior = previous();
    if (prior) return prior;
    if (action === 'create') {
      describe(args.kind);
      const { version: v } = await run({
        task: 'create',
        kind: args.kind,
        ...(entry.starter ? { starter: entry.starter } : {}),
      });
      fit({ v });
      return commit(() => {
        publish(owner, args.kind, v);
        return {
          artifactId: v.artifactId,
          versionId: v.versionId,
          contentHash: v.contentHash,
          display: { number: 1, label: '版 1' },
        };
      });
    }
    check(args.versionId === h.versionId, 'stale-source', 409);
    describe(h.kind);
    const job = { kind: h.kind, current: source(current) };
    if (action === 'prepare') {
      const key = randomUUID();
      const { prepared } = await run({
        ...job,
        task: 'prepare',
        proposal: { id: key, summary: args.summary, operations: args.operations },
      });
      // The full source, result, diff and declarations must fit together in the human view.
      fit({
        prepared,
        content: current.content,
        description: describe(h.kind),
        reserve: ' '.repeat(8192),
      });
      return commit(() => {
        store.put(owner, 'proposal', key, {
          id,
          actor,
          grant: store.sign('grant', user),
          base: h.versionId,
          summary: args.summary,
          prepared,
          status: 'pending',
          expires: now() + 900_000,
        });
        const saved = store.get(owner, 'proposal', key);
        return {
          artifactId: id,
          proposalId: key,
          versionId: h.versionId,
          display: { ...states().describe(saved, h), expires: saved.expires, author: saved.actor },
        };
      });
    }
    check(human && ['undo', 'save', 'accept', 'reject'].includes(action), 'human-only', 403);
    const metadataRow = pid ? proposal(owner, id, pid) : null;
    const p = pid ? await loadBody(metadataRow) : null;
    check(args.proof === proof(p), 'review-required', 409);
    let v;
    if (action === 'save') {
      check(ownerEditor && !pid && !p, 'editor-link-required', 403);
      ({ version: v } = await run({
        ...job,
        task: 'save',
        proposal: { operations: args.operations },
      }));
      check(v.reason === 'save' && v.contentHash === args.resultHash, 'result-changed', 409);
    } else if (action === 'undo') {
      check(
        ((h.reason === 'save' && !p) || h.reason === 'accept') &&
          h.parentVersionId &&
          (!p || p.decision?.versionId === h.versionId),
        'no-undo',
        409,
      );
      const parent = await loadBody(version(owner, id, h.parentVersionId));
      ({ version: v } = await run({ ...job, task: 'undo', parent }));
      check(v.contentHash === parent.contentHash, 'invalid-history', 409);
    } else {
      check(p && state(p, h) === 'pending', 'not-pending', 409);
      if (action === 'accept') {
        ({ version: v } = await run({ ...job, task: 'accept', prepared: p.prepared }));
        check(await matchesPrepared(p.prepared.record, v.content), 'result-changed', 409);
      }
    }
    if (v)
      check(
        v.artifactId === id &&
          v.parentVersionId === h.versionId &&
          (await contentHash(v.content)) === v.contentHash,
        'result-changed',
        409,
      );
    if (v && entry.reviewKey) {
      check(
        (await entry.verifyResult({
          owner,
          actor,
          action,
          head: { ...h },
          version: globalThis.structuredClone(v),
          reviewKey: entry.reviewKey,
          proof: args.proof,
          signal,
          requestId: args.requestId,
        })) === true,
        'unverified-result',
        409,
      );
    }
    return commit(() => {
      const [body] = args.ticket.split('.');
      check(
        now() < JSON.parse(Buffer.from(body, 'base64url').toString('utf8'))[2],
        'expired-link',
        403,
      );
      if (action !== 'undo' && action !== 'save') {
        const stored = proposal(owner, id, pid);
        check(store.sign(stored) === store.sign(metadataRow), 'review-required', 409);
        const latest = p;
        check(state(latest, h) === 'pending' && args.proof === proof(latest), 'not-pending', 409);
        if (v) check(v.contentHash === latest.prepared.record.resultHash, 'result-changed', 409);
        store.put(owner, 'proposal', pid, {
          ...p,
          status: v ? 'accepted' : 'rejected',
          decision: { actor, at: now(), versionId: v?.versionId },
        });
      }
      if (v) publish(owner, h.kind, v);
      return { artifactId: id, versionId: v?.versionId ?? h.versionId, action };
    });
  };
}
