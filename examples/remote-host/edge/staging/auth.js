const { document, location, navigator, PublicKeyCredential, fetch } = globalThis;
const el = (id) => document.getElementById(id);
const mode =
  location.pathname === '/authorize' ? 'oauth' : location.pathname === '/signin' ? 'web' : null;
const message = (text) => (el('message').textContent = text);
if (mode) el('purpose').hidden = el('parameter').hidden = true;
const fail = () => message('本人確認が完了しませんでした。操作と有効期限を確認してください。');
async function post(action, data) {
  const r = await fetch('/' + action, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-oep-csrf': document.querySelector('meta[name="csrf"]').content,
    },
    body: JSON.stringify(data),
  });
  if (!r.ok) throw Error();
  return r.json();
}
async function authenticate() {
  const subject = el('subject').value;
  const purpose = mode ?? el('action').value;
  let result = await post('begin', {
    subject,
    purpose,
    parameter: el('code').value,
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
  }
  if (purpose === 'web') return location.replace(result.redirect);
  if (purpose !== 'oauth') {
    message(
      result.recovery
        ? '登録しました。復旧コードを安全な場所に保管し、予備の鍵を追加してください。\n' +
            result.recovery
        : result.keys
          ? '現在の鍵の ID\n' + result.keys.join('\n')
          : '完了しました。',
    );
    return;
  }
  el('login').hidden = true;
  el('consent').hidden = false;
  el('client').textContent = result.client + ' → ' + result.redirectUri;
  el('scope').textContent =
    '利用者 ' +
    subject +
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
  authenticate().catch(fail);
};
