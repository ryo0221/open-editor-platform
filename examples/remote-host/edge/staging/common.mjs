import { randomBytes, createHash } from 'node:crypto';
import { Failure, check } from '../../failure.mjs';
export const { Response, Request, URL, URLSearchParams } = globalThis;
export const random = () => randomBytes(32).toString('base64url');
export const digest = (value) => createHash('sha256').update(value).digest('base64url');
export const headers = {
  'Cache-Control': 'no-store',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Content-Security-Policy':
    "default-src 'none'; img-src data:; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
};
export const json = (data, status = 200, extra = {}) =>
  Response.json(data, { status, headers: { ...headers, ...extra } });
export const asset = (body, type = 'text/html', extra = {}) =>
  new Response(body, {
    headers: { ...headers, ...extra, 'Content-Type': type + '; charset=utf-8' },
  });
export const cookie = (name, value, age = 300) =>
  '__Host-' +
  name +
  '=' +
  value +
  '; Max-Age=' +
  age +
  '; Secure; HttpOnly; SameSite=Strict; Path=/';
export function cookieOf(request, name) {
  const prefix = '__Host-' + name + '=';
  const found = (request.headers.get('cookie') ?? '')
    .split(/;\s*/)
    .filter((x) => x.startsWith(prefix));
  return found.length === 1 ? found[0].slice(prefix.length) : '';
}
export const scopes = ['oep:read', 'oep:create', 'oep:prepare'];
export function configuration(env) {
  const origins = [env.AUTH_ORIGIN, env.MCP_ORIGIN, env.WEB_ORIGIN];
  check(
    new Set(origins).size === 3 &&
      origins.every((x) => x.startsWith('https://') && new URL(x).origin === x),
    'configuration',
    503,
  );
}
export function worker(role, handle) {
  return {
    async fetch(request, env) {
      try {
        configuration(env);
        const url = new URL(request.url);
        check(url.origin === env[role + '_ORIGIN'], 'not-found', 404);
        return await handle(request, env, url);
      } catch (e) {
        return failure(e);
      }
    },
  };
}
export const failure = (e) =>
  e instanceof Failure ? json({ error: e.message }, e.status) : json({ error: 'unavailable' }, 503);
export function route(env, subject, action, data) {
  check(typeof subject === 'string' && /^[a-z0-9_-]{16,64}$/i.test(subject), 'unauthorized', 401);
  return env.AUTH.get(env.AUTH.idFromName(subject)).fetch('https://internal.invalid/', {
    method: 'POST',
    body: JSON.stringify({ subject, action, data }),
  });
}
export function sameSite(request, origin) {
  check(
    request.method === 'POST' &&
      request.headers.get('origin') === origin &&
      !request.headers.has('authorization'),
    'forbidden',
    403,
  );
}
