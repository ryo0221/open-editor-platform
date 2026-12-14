const { document, location, navigator, PublicKeyCredential, fetch } = globalThis;
const el = (id) => document.getElementById(id);
const mode =
  location.pathname === '/authorize' ? 'oauth' : location.pathname === '/signin' ? 'web' : null;
const message = (text) => (el('message').textContent = text);
if (mode) el('purpose').hidden = el('parameter').hidden = true;
const guidance = {
  InvalidStateError:
    'この保存先にはもう鍵があります。別の保存先（Windows Hello など）を選んでください。',
  NotAllowedError:
    'キャンセル、時間切れ、またはスマートフォンとの接続失敗です。両端末の Bluetooth を確認して再試行してください。',
  AbortError: '操作が中断されました。もう一度お試しください。',
  SecurityError:
    'このページではパスキーを使えません。正しいサイトをブラウザーで開き直してください。',
  'expired-page': 'このページの有効期限（5 分）が切れました。再読み込みしてください。',
  'invite-expired': '招待コードの有効期限（3 分）が切れました。新しい招待を依頼してください。',
  limited: '試行回数の上限です。1 分ほど待ってください。',
};
const fail = (e) => {
  el('reload').hidden = e.name !== 'expired-page';
  message(guidance[e.name] ?? '本人確認が完了しませんでした。操作を確認してください。');
};
el('reload').onclick = el('switch').onclick = () => location.reload();
const fields = () => {
  el('parameter').hidden = mode || !['register', 'revoke'].includes(el('action').value);
  el('nameRow').hidden = mode || el('action').value !== 'rename';
};
el('action').onchange = fields;
fields();
let last = Date.now();
function activity() {
  if (Date.now() - last < 120000) return;
  last = Date.now();
  post('touch', {}).catch(fail);
}
for (const event of ['pointerdown', 'keydown']) document.addEventListener(event, activity);
async function post(action, data) {
  const r = await fetch('/' + action, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-oep-csrf': document.querySelector('meta[name="csrf"]').content,
    },
    body: JSON.stringify(data),
  });
  if (!r.ok) {
    const code = (await r.json().catch(() => ({}))).error;
    const e = Error();
    e.name =
      r.status === 429
        ? 'limited'
        : ['expired-page', 'invite-expired'].includes(code)
          ? code
          : 'failed';
    throw e;
  }
  return r.json();
}
async function authenticate() {
  let subject = el('subject').value.trim();
  const purpose = mode ?? el('action').value;
  let result = await post('begin', {
    subject,
    purpose,
    parameter: purpose === 'rename' ? el('displayName').value : el('code').value,
    query: location.search,
    binding: new globalThis.URLSearchParams(location.search).get('binding'),
  });
  el('code').value = '';
  while (result.options) {
    const { options, registration } = result;
    const credential = registration
      ? await navigator.credentials.create({
          publicKey: PublicKeyCredential.parseCreationOptionsFromJSON(options),
        })
      : await navigator.credentials.get({
          publicKey: PublicKeyCredential.parseRequestOptionsFromJSON(options),
        });
    result = await post('complete', {
      subject,
      challenge: options.challenge,
      response: credential.toJSON(),
    });
    subject = result.subject ?? subject;
  }
  if (result.displayName) {
    el('account').textContent = '利用者　' + result.displayName;
    el('switch').hidden = false;
    el('subject').value = subject;
  }
  if (purpose === 'web') {
    el('login').hidden = true;
    el('continue').hidden = false;
    el('continue').onclick = () => location.replace(result.redirect);
    return;
  }
  if (purpose !== 'oauth') {
    message(
      result.recovery
        ? '登録しました。復旧コードを安全な場所に保管し、予備の鍵を追加してください。\n' +
            result.recovery
        : result.keys
          ? '現在の鍵\n' +
            result.keys
              .map((k) =>
                [
                  '登録 ' + new Date(k.created).toLocaleString('ja-JP'),
                  '最終利用 ' +
                    (k.lastUsed ? new Date(k.lastUsed).toLocaleString('ja-JP') : '未使用'),
                  k.backedUp ? '同期済み' : '未同期',
                  k.id,
                ].join('　'),
              )
              .join('\n')
          : '完了しました。',
    );
    return;
  }
  el('login').hidden = true;
  el('consent').hidden = false;
  el('client').textContent = result.client + ' → ' + result.redirectUri;
  el('scope').textContent =
    '利用者 ' +
    result.displayName +
    ' が許可する操作　' +
    result.scope
      .map(
        (s) => ({ 'oep:read': '閲覧', 'oep:create': '新規作成', 'oep:prepare': '変更の提案' })[s],
      )
      .join('、');
  for (const id of result.ids) {
    const label = document.createElement('label');
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.value = id;
    label.append(box, id);
    el('artifacts').append(label);
  }
  el('allow').onclick = () =>
    post('consent', {
      subject,
      id: result.id,
      allow: true,
      offline: el('offline').checked,
      artifacts: [...document.querySelectorAll('#artifacts input:checked')].map((b) => b.value),
    })
      .then((data) => location.replace(data.redirect))
      .catch(fail);
  el('deny').onclick = () => location.replace('about:blank');
}
el('login').onsubmit = (e) => {
  e.preventDefault();
  message('');
  const submit = el('login').querySelector('button');
  submit.disabled = true;
  authenticate()
    .catch(fail)
    .finally(() => {
      submit.disabled = false;
    });
};
