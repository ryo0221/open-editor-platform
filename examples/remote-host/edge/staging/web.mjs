import {
  cookie,
  cookieOf,
  random,
  digest,
  route,
  asset,
  worker,
  sameSite,
  Response,
} from './common.mjs';
import { check } from '../../failure.mjs';
import { readJson } from '../../read-json.mjs';
import { files } from 'oep:web-assets';
import { canvas } from 'oep:canvas';
export default worker('WEB', async (request, env, url) => {
  const path = url.pathname;
  const login = () =>
    asset(files['signin.html'].replace('AUTH_ORIGIN', env.AUTH_ORIGIN), 'text/html', {
      'Set-Cookie': cookie('oep-state', random()),
    });
  check(!request.headers.has('authorization'), 'unauthorized', 401);
  if (request.method === 'GET') {
    if (path === '/canvas.js') return asset(canvas.js, 'text/javascript');
    if (path === '/canvas.css') return asset(canvas.css, 'text/css');
    if (path === '/finish' || path === '/signin')
      return asset(
        files['signin.html'].replace('AUTH_ORIGIN', env.AUTH_ORIGIN),
        'text/html',
        path === '/signin' ? { 'Set-Cookie': cookie('oep-state', random()) } : {},
      );
    if (path === '/signin.js' || path === '/review.css')
      return asset(files[path.slice(1)], path.endsWith('js') ? 'text/javascript' : 'text/css');
    if (path === '/binding') {
      const state = cookieOf(request, 'oep-state');
      check(state, 'forbidden', 403);
      return Response.json(
        { binding: digest(state) },
        { headers: { 'Cache-Control': 'no-store' } },
      );
    }
  } else sameSite(request, env.WEB_ORIGIN);
  const args =
    request.method === 'POST'
      ? await readJson(
          request.body ?? [],
          request.headers.get('content-type'),
          new globalThis.URL(request.url).pathname === '/human/save' ? 6 * 1024 * 1024 : undefined,
        )
      : undefined;
  if (path === '/redeem' && args) {
    const state = cookieOf(request, 'oep-state');
    check(state && request.headers.get('x-oep-csrf') === digest(state), 'forbidden', 403);
    return route(env, args.code.split('.')[0], 'identity', {
      action: 'redeem',
      body: { code: args.code, binding: digest(state) },
    });
  }
  const session = cookieOf(request, 'oep-review');
  if (!session && path === '/review') return login();
  check(session, 'unauthorized', 401);
  const headers = {
    cookie: '__Host-oep-review=' + session,
    'content-type': 'application/json',
    origin: env.WEB_ORIGIN,
    'x-oep-csrf': request.headers.get('x-oep-csrf') ?? '',
  };
  const response = await route(env, session.split('.')[0], 'review', {
    url: request.url,
    method: request.method,
    headers,
    body: JSON.stringify(args),
  });
  if (path === '/review' && response.status === 401) return login();
  return response;
});
