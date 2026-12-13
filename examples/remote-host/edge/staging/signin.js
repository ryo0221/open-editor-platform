const { document, location, fetch, sessionStorage } = globalThis;
async function start() {
  const { binding } = await (await fetch('/binding')).json();
  if (!binding) throw Error();
  if (location.pathname !== '/finish') {
    sessionStorage.setItem('review', location.hash);
    location.replace(
      document.querySelector('meta[name="auth"]').content + '/signin?binding=' + binding,
    );
    return;
  }
  const code = location.hash.slice(1);
  globalThis.history.replaceState(null, '', '/finish');
  const result = await fetch('/redeem', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-oep-csrf': binding },
    body: JSON.stringify({ code }),
  });
  if (!result.ok) throw Error();
  const hash = sessionStorage.getItem('review');
  sessionStorage.removeItem('review');
  location.replace('/review' + (hash ?? ''));
}
start().catch(() => {
  document.getElementById('message').textContent =
    '確認できませんでした。元のリンクからやり直してください。';
});
