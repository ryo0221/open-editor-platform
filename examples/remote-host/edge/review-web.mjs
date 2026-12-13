// In-process test adapter. The browser and the identity service are connected
// by the trusted test driver; no public sign-in or cookie delivery endpoint.
import { randomBytes, randomUUID, createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { URL } from 'node:url';
import { z } from 'zod';
import { assets, readJson, web } from '../server.mjs';
import { check, Failure } from '../isolation.mjs';

const cookieName = '__Host-oep-review';
const { Response } = globalThis;
const digest = (value) => createHash('sha256').update(value).digest('hex');
const headers = {
  'Cache-Control': 'no-store',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy':
    "default-src 'none'; img-src data:; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
};

export function reviewWeb({ origin, db, account, sign, dispatch }) {
  async function beginLogin(subject) {
    const binding = randomUUID();
    const request = await account.begin(subject, binding, 'login');
    const challenge = request.options.challenge;
    return {
      request,
      async finish(assertion) {
        const identity = await account.complete(subject, binding, challenge, assertion);
        check(identity?.subject === subject, 'unauthorized', 401);
        const raw = randomBytes(32).toString('base64url');
        const row = await db
          .prepare(
            `INSERT INTO web_session
        SELECT ?,?,i.id,i.epoch,e.epoch,unixepoch()*1000+300000
        FROM identity i JOIN entitlement e ON i.id=e.subject WHERE i.id=? AND i.epoch=?
        AND e.product='oep' AND e.enabled=1 AND NOT EXISTS(SELECT 1 FROM identity_hold WHERE subject=i.id)
        RETURNING id`,
          )
          .bind(randomUUID(), digest(raw), subject, identity.epoch)
          .first();
        check(row, 'unauthorized', 401);
        return cookieName + '=' + raw + '; Max-Age=300; Secure; HttpOnly; SameSite=Strict; Path=/';
      },
    };
  }
  async function session(request) {
    check(!request.headers.has('authorization'), 'unauthorized', 401);
    const values = (request.headers.get('cookie') ?? '')
      .split(/;\s*/)
      .filter((v) => v.startsWith(cookieName + '='));
    check(values.length === 1, 'unauthorized', 401);
    const key = digest(values[0].slice(cookieName.length + 1));
    const row = await db
      .prepare(
        `SELECT s.id,s.subject AS owner,s.expires,s.identityEpoch,s.productEpoch,
      (SELECT json_group_array(a.id) FROM artifact a WHERE a.owner=s.subject AND a.product='oep') AS ids
      FROM web_session s JOIN identity i ON i.id=s.subject JOIN entitlement e ON e.subject=s.subject
      WHERE s.digest=? AND s.expires>unixepoch('subsec')*1000 AND i.epoch=s.identityEpoch
      AND e.product='oep' AND e.enabled=1 AND e.epoch=s.productEpoch
      AND NOT EXISTS(SELECT 1 FROM identity_hold WHERE subject=i.id)`,
      )
      .bind(key)
      .first();
    check(row, 'unauthorized', 401);
    const { ids, ...user } = row;
    return {
      user: { ...user, role: 'human', scope: JSON.parse(ids).sort() },
      csrf: sign('csrf', key),
    };
  }
  async function handle(request) {
    try {
      const url = new URL(request.url);
      check(url.origin === origin && !url.search, 'not-found', 404);
      const { user, csrf } = await session(request);
      const asset = assets.get(url.pathname);
      if (asset && request.method === 'GET') {
        const [type, file] = asset;
        let body = readFileSync(new URL('../' + file, import.meta.url), 'utf8');
        if (file === 'review.html')
          body = body
            .replace('</head>', '<meta name="oep-csrf" content="' + csrf + '"></head>')
            .replace('<form id="login">', '<form id="login" hidden>');
        return new Response(body, {
          headers: { ...headers, 'Content-Type': type + '; charset=utf-8' },
        });
      }
      const action = url.pathname.slice('/human/'.length);
      check(
        url.pathname.startsWith('/human/') && (action === 'exit' || Object.hasOwn(web, action)),
        'not-found',
        404,
      );
      check(
        request.method === 'POST' &&
          request.headers.get('origin') === origin &&
          request.headers.get('x-oep-csrf') === csrf,
        'forbidden',
        403,
      );
      const args = await readJson(request.body ?? [], request.headers.get('content-type'));
      if (action === 'exit') {
        await db.prepare('DELETE FROM web_session WHERE id=?').bind(user.id).run();
        return Response.json(
          { ok: true },
          {
            headers: {
              ...headers,
              'Set-Cookie': cookieName + '=; Max-Age=0; Secure; HttpOnly; SameSite=Strict; Path=/',
            },
          },
        );
      }
      const parsed = z.strictObject(web[action]).safeParse(args);
      check(parsed.success, 'invalid-input');
      const result = await dispatch(user, action, parsed.data, request.signal);
      check(sign(user) === sign((await session(request)).user), 'access-changed', 403);
      return Response.json(result, { headers });
    } catch (e) {
      const error = e instanceof Failure ? e : new Failure('request-failed', 503);
      return Response.json({ error: error.message }, { headers, status: error.status });
    }
  }
  return { beginLogin, handle };
}
