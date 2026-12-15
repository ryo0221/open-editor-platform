// The fragment grants no access. Hold the human credential in memory only.
const { document, location, crypto, fetch, URL } = globalThis;
const el = (id) => document.getElementById(id);
const csrf = document.querySelector('meta[name="oep-csrf"]')?.content;
let ticket = location.hash.slice(1),
  key = '',
  shown;
const json = (value) => JSON.stringify(value, null, 2);
const status = {
  revoked: '提案者の権限が変わりました',
  pending: '承認待ち',
  accepted: '採用済み',
  rejected: '拒否済み',
  expired: '期限切れ',
  stale: '保存版が更新されました',
};
const errors = {
  'expired-link': 'リンクの期限が切れました。新しいリンクを取得してください。',
  unauthorized: csrf
    ? '本人確認の期限が切れました。下書きを手元に控え、別のタブで本人確認してください。'
    : '本人用キーを確認してください。',
  'access-or-version-changed':
    '版または権限が変わりました。下書きは残っています。別のタブで最新版を確認してください。',
  'stale-source': '別の変更が保存されました。最新版を開いてください。',
  'not-pending': 'この案は採用できません。状態を確認してください。',
};
async function request(action, body) {
  const response = await fetch('/human/' + action, {
    method: 'POST',
    headers: {
      ...(csrf ? { 'X-OEP-CSRF': csrf } : { Authorization: 'Bearer ' + key }),
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });
  const data = await response.json();
  if (
    action === 'save' &&
    !response.ok &&
    (response.status === 413 || response.status === 429 || data.error?.startsWith('resource-limit'))
  )
    throw Error(
      '保存の上限に達しました。下書きは残っています。変更量を減らすか、時間をおいてください。',
    );
  if (!response.ok) throw Error(errors[data.error] ?? '操作を完了できませんでした。 ' + data.error);
  return data;
}
function handle(id, action) {
  const form = el(id).tagName === 'FORM';
  el(id).addEventListener(form ? 'submit' : 'click', async (e) => {
    e.preventDefault();
    el('error').hidden = true;
    el('message').textContent = '';
    const buttons = document.querySelectorAll('button:not(#canvas button):not(:disabled)');
    for (const b of buttons) b.disabled = true;
    try {
      await action();
    } catch (error) {
      el('error').hidden = false;
      el('error').textContent = error.message;
    } finally {
      for (const b of buttons) b.disabled = false;
    }
  });
}
// Convenience fields for the verified default templates. The SDK owns operation versions.
function field(kind, c) {
  switch (kind) {
    case 'document': {
      const b = c.blocks[0];
      if (typeof b?.text !== 'string') return;
      return [
        b.text,
        'text.replace',
        (text) => ({ segment: b.id, start: 0, end: b.text.length, expected: b.text, text }),
      ];
    }
    case 'slide':
      if (c.slides[0])
        return [
          c.slides[0].title,
          'slide.set-title',
          (title) => ({ slide: c.slides[0].id, title }),
        ];
      break;
    case 'schedule':
      if (c.events[0])
        return [c.events[0].title, 'event.set-text', (title) => ({ event: c.events[0].id, title })];
      break;
    case 'estimate':
      return [
        c.title,
        'content.patch',
        (title) => ({
          ops: [
            { op: 'test', path: '/title', value: JSON.stringify(c.title) },
            { op: 'replace', path: '/title', value: JSON.stringify(title) },
          ],
        }),
      ];
    case 'ladder':
      return [
        c.name,
        'ladder.edits',
        (name) => ({ edits: JSON.stringify([{ type: 'setProgram', name }]) }),
      ];
  }
}
let unmount,
  editing,
  dirty = false;
function markDirty(changed = true) {
  if (!changed) {
    dirty = false;
    delete el('draft').dataset.dirty;
    el('draft').textContent = shown.display.label + ' · 保存済み';
    el('undo').hidden = !shown.undoVersion;
    return;
  }
  dirty = true;
  el('draft').dataset.dirty = 'true';
  el('draft').textContent = '下書き · この画面だけ';
  el('undo').hidden = true;
}
globalThis.addEventListener('beforeunload', (e) => {
  if (dirty) {
    e.preventDefault();
    e.returnValue = true;
  }
});
handle('refresh', async () => {
  if (dirty) globalThis.open(location.href, '_blank', 'noopener,noreferrer');
  else location.reload();
});
let saving = false;
async function saveDraft() {
  if (saving || !editing) return;
  saving = true;
  const active = editing;
  el('surface').inert = true;
  try {
    const body = await active.prepare();
    await request('save', {
      ticket,
      proof: shown.proof,
      requestId: crypto.randomUUID(),
      versionId: shown.head.versionId,
      ...body,
    });
    dirty = false;
    await display();
    el('message').textContent = '新しい版に保存しました。';
  } catch (e) {
    if (
      e.message === 'not-writable' ||
      e.message === 'invalid-content' ||
      e.message === 'invalid-batch'
    )
      throw Error('この変更は保存できません。下書きで入力内容を確認してください。');
    throw e;
  } finally {
    active.unlock();
    el('surface').inert = false;
    saving = false;
  }
}
handle('save', saveDraft);
async function editCanvas(path, data) {
  const node = document.createElement('div');
  const root = node.attachShadow({ mode: 'open' });
  el('surface').replaceChildren(node);
  const css = document.createElement('link');
  css.rel = 'stylesheet';
  css.href = path + '.css';
  const ready = new Promise((resolve, reject) => {
    css.onload = resolve;
    css.onerror = () => reject(Error('スタイルを読み込めませんでした。'));
  });
  const pane = document.createElement('div');
  root.append(css, pane);
  const [module] = await Promise.all([import(path + '.js'), ready]);
  el('owner').hidden = false;
  el('draft').textContent = data.display.label + ' · 保存済み';
  delete el('draft').dataset.dirty;
  el('latest').target = '_blank';
  el('latest').rel = 'noopener';
  editing = module.mount(pane, {
    kind: data.head.kind,
    content: data.content,
    onChange: markDirty,
    save: saveDraft,
    onError: unavailable,
  });
}

function unavailable() {
  el('owner').hidden = true;
  editing = undefined;
  for (const id of ['decisions', 'undo', 'edit']) el(id).hidden = true;
  el('canvas').textContent = '表示できません。新しいリンクから開き直してください。';
}
async function display() {
  editing?.unmount();
  editing = undefined;
  el('owner').hidden = true;
  if (el('canvas')) {
    unmount?.();
    unmount = undefined;
    for (const id of ['decisions', 'undo', 'edit']) el(id).hidden = true;
    el('canvas').textContent = '読み込み中…';
  }
  const data = await request('view', { ticket });
  shown = data;
  const { head, content, review, preview } = data;
  el('login').hidden = true;
  el('exit').hidden = false;
  el('work').hidden = false;
  el('kind').textContent = head.kind;
  el('title').textContent =
    review?.atHead === false
      ? '採用済み（現在は別の版）'
      : review
        ? status[review.status]
        : '保存版の確認';
  const { display } = data;
  const latest = display?.pending.latest;
  el('latest').hidden = !latest || latest.proposalId === review?.proposalId;
  if (latest) el('latest').href = latest.editor;
  else el('latest').removeAttribute('href');
  el('title').textContent = review?.label ?? display?.label ?? el('title').textContent;
  el('version').textContent = head.artifactId + ' / ' + head.versionId;
  el('summary').textContent = review
    ? review.proposedBy +
      ' · ' +
      review.summary +
      (review.status === 'pending'
        ? ' · 期限 ' + new Date(review.expires).toLocaleString('ja-JP')
        : '')
    : '';
  if (!el('canvas')) {
    el('before').textContent = json(content);
    el('candidate').hidden = !review;
    el('after').textContent = json(preview) ?? '';
  }
  el('changes').hidden = !review && !data.pendingDiff;
  el('diff').textContent = json(review?.diff ?? data.pendingDiff) ?? '';
  if (el('canvas')) {
    const { mount } = await import(el('canvas').dataset.module);
    el('canvas').replaceChildren();
    // Only label the proposal's own base as the before image.
    const compare = review ? review.base === head.versionId : latest?.base === head.versionId;
    unmount = mount(
      el('canvas'),
      {
        kind: head.kind,
        content,
        preview: compare ? preview : undefined,
        display,
        reviewLabel: review?.label,
        pending: review ? review.status === 'pending' : !!latest,
      },
      unavailable,
    );
  }
  if (data.readOnly) {
    el('version').textContent = '閲覧専用 · ' + head.versionId;
    for (const id of ['decisions', 'undo', 'edit']) el(id).hidden = true;
    return;
  }
  const pending = review?.status === 'pending';
  el('decisions').hidden = !pending;
  el('undo').hidden = !data.undoVersion;
  el('target').textContent = data.undoVersion ? '戻り先の版 ' + data.undoVersion : '';
  if (el('canvas')) {
    el('edit').hidden = true;
    if (!review) {
      const { editorPath } = await import(el('canvas').dataset.module);
      const path = editorPath(head.kind);
      if (path)
        await editCanvas(
          new URL(path, new URL(el('canvas').dataset.module, location.origin)).pathname,
          data,
        );
    }
    return;
  }
  const edit = field(head.kind, content);
  el('edit').hidden = pending || !edit;
  el('value').value = edit?.[0] ?? '';
}
handle('login', async () => {
  key = el('key').value;
  el('key').value = '';
  await display();
});
handle('exit', async () => {
  if (csrf) {
    await request('exit', {});
    location.replace('about:blank');
  } else location.replace('/review');
});
for (const action of ['accept', 'reject', 'undo']) {
  handle(action, async () => {
    await request(action, {
      ticket,
      requestId: crypto.randomUUID(),
      versionId: shown.head.versionId,
      proof: shown.proof,
    });
    await display();
    el('message').textContent = {
      accept: '採用して保存しました。',
      reject: '変更案を拒否しました。',
      undo: '直前の保存を取り消し、新しい版に保存しました。',
    }[action];
  });
}
handle('edit', async () => {
  const { head, content, operations } = shown;
  const [, id, build] = field(head.kind, content);
  const operation = operations.find((d) => d.id === id);
  if (!operation) throw Error('この操作は利用できません。');
  const { artifactId, proposalId } = await request('prepare', {
    artifactId: head.artifactId,
    versionId: head.versionId,
    requestId: crypto.randomUUID(),
    summary: 'Web 編集',
    operations: [{ id, version: operation.version, input: build(el('value').value) }],
  });
  const { editor } = await request('status', { artifactId, proposalId });
  ticket = new URL(editor).hash.slice(1);
  globalThis.history.replaceState(null, '', '#' + ticket);
  await display();
  globalThis.scrollTo(0, 0);
});

if (csrf)
  display().catch(() => {
    el('error').hidden = false;
    el('error').textContent = '表示できません。本人確認とリンクの期限を確認してください。';
  });

// Text-only hosts keep their owner credential in memory. Follow the signed
// ticket in this tab, hiding the previous decision controls before any I/O.
globalThis.addEventListener('hashchange', () => {
  if (
    el('canvas') ||
    !shown ||
    el('work').hidden ||
    document.querySelector('#work button:disabled')
  )
    return location.reload();
  ticket = location.hash.slice(1);
  el('work').hidden = true;
  display().catch(() => location.reload());
});
