// In-process test adapter. The browser and the identity service are connected
// by the trusted test driver; no public sign-in or cookie delivery endpoint.
import { randomBytes, randomUUID, createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { URL } from 'node:url';
import { check } from '../failure.mjs';
import { reviewWeb as handler } from './review-handler.mjs';
const cookieName = '__Host-oep-review';
const digest = (value) => createHash('sha256').update(value).digest('hex');
export function reviewWeb({ db, account, ...options }) {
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
  return {
    beginLogin,
    ...handler({
      ...options,
      db,
      load: (file) => readFileSync(new URL('../' + file, import.meta.url), 'utf8'),
    }),
  };
}
