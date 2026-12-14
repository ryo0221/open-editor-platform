import { check } from './failure.mjs';

// Derive ordinals from immutable parent links. Neither list position nor
// wall-clock time is a version. Works for records created before numbering.
export function artifactStates(store, owner, state, link, viewer) {
  const versions = new Map(),
    proposals = new Map();
  function* rows(collection) {
    for (let offset = 0; ; offset += 21) {
      const page = store.page(owner, collection, offset, '*');
      yield* page;
      if (page.length < 21) return;
    }
  }
  for (const v of rows('version'))
    versions.set(v.versionId, { parent: v.parentVersionId, id: v.artifactId, reason: v.reason });
  for (const p of rows('proposal')) {
    if (!proposals.has(p.id)) proposals.set(p.id, []);
    proposals.get(p.id).push(p);
  }
  const index = new Map();
  function ordinal(h, id) {
    if (!index.has(h.artifactId)) {
      const chain = new Map();
      let key = h.versionId;
      while (key) {
        const v = versions.get(key);
        check(v?.id === h.artifactId && !chain.has(key), 'invalid-history', 409);
        chain.set(key, chain.size);
        key = v.parent;
      }
      index.set(h.artifactId, chain);
    }
    const chain = index.get(h.artifactId);
    check(chain.has(id), 'invalid-history', 409);
    return chain.size - chain.get(id);
  }
  function describe(p, h) {
    const baseNumber = ordinal(h, p.base);
    const status = state(p, h);
    const saved = p.decision?.versionId;
    const acceptedNumber = saved ? ordinal(h, saved) : undefined;
    const undone =
      saved &&
      [...index.get(h.artifactId).keys()].some(
        (id) => versions.get(id).parent === saved && versions.get(id).reason === 'undo',
      );
    const labels = {
      pending: '承認待ち',
      accepted: '採用済み → 版 ' + acceptedNumber + (undone ? '・取り消し' : ''),
      rejected: '拒否',
      expired: '期限切れ',
      stale: '元の版が更新されました',
      revoked: '提案者の権限が失効しました',
    };
    return {
      baseNumber,
      acceptedNumber,
      proposedBy: p.actor.startsWith('human/') ? '本人' : 'AI（' + p.actor.slice(6, 12) + '）',
      label: '版 ' + baseNumber + ' への提案・' + labels[status],
    };
  }
  function summary(h, v = h) {
    const number = ordinal(h, v.versionId);
    const items = (proposals.get(h.artifactId) ?? []).filter((p) => state(p, h) === 'pending');
    const newest = items.at(-1);
    // Other grants may see the count, never another grant's identity or ticket.
    const p = viewer === null || newest?.actor === viewer ? newest : undefined;
    const latest = p && {
      ...describe(p, h),
      proposalId: p.proposalId,
      base: p.base,
      author: p.actor,
      expires: p.expires,
      preview: link(owner, h.artifactId, p.proposalId, p.base),
      editor: link(owner, h.artifactId, p.proposalId),
    };
    const label = '版 ' + number + (v.reason === 'undo' ? '・取り消し' : '');
    return {
      number,
      label,
      pending: { count: items.length, latest },
      note: p
        ? label +
          ' は保存版です。' +
          items.length +
          ' 件の提案があります。最新は' +
          latest.label +
          '。'
        : newest
          ? label +
            ' は保存版です。承認待ち ' +
            items.length +
            ' 件。本人の確認画面で確認してください。'
          : label,
    };
  }
  return { summary, describe };
}
