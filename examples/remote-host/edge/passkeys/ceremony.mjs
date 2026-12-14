import { nameOf, normalizeName } from './name.mjs';
// Host supplies the browser binding, RP ID and challenge storage. Recovery requires separate proofs.
import { randomBytes, createHash } from 'node:crypto';
import { Buffer } from 'node:buffer';
import {
  generateRegistrationOptions,
  generateAuthenticationOptions,
  verifyRegistrationResponse,
  verifyAuthenticationResponse,
} from '@simplewebauthn/server';

const rpID = 'auth.oep.test';
export const origin = 'https://' + rpID;
const random = () => randomBytes(32).toString('base64url');
const hash = (secret) => createHash('sha256').update(secret).digest('hex');
const requireState = (ok) => {
  if (!ok) throw Error('not authorized');
};
const live = (state) => state.keys.filter((k) => !k.revoked);
const ttl = 3 * 60_000;

// D1 adapter for this proof. The revision protects simultaneous completions.
// A successful change updates all dependent records in the same statement.
export async function install(db) {
  await db.batch(
    [
      'CREATE TABLE accounts(subject TEXT PRIMARY KEY REFERENCES identity, revision INTEGER, action TEXT, data TEXT) STRICT',
      'CREATE TABLE credential_owner(id TEXT PRIMARY KEY, subject TEXT REFERENCES identity) STRICT',
      'CREATE TABLE notices(subject TEXT, revision INTEGER, action TEXT, PRIMARY KEY(subject,revision)) STRICT',
      `CREATE TRIGGER changed AFTER UPDATE ON accounts BEGIN
       INSERT INTO credential_owner SELECT json_extract(NEW.data,'$.keys[#-1].id'), NEW.subject
         WHERE NEW.action IN ('register','add','recover');
       UPDATE identity SET epoch=epoch+1 WHERE id=NEW.subject AND NEW.action IN ('revoke','freeze','cancel','recover');
       INSERT INTO identity_hold SELECT NEW.subject WHERE NEW.action='freeze';
       DELETE FROM identity_hold WHERE subject=NEW.subject AND NEW.action IN ('cancel','recover');
       INSERT INTO notices SELECT NEW.subject,NEW.revision,NEW.action WHERE NEW.action!='login';
    END`,
    ].map((sql) => db.prepare(sql)),
  );
}

export function ceremonies(
  db,
  {
    now = Date.now,
    verifySeparateProof,
    approve,
    waitMs,
    beforeSave,
    afterProof,
    rpID = new globalThis.URL(origin).hostname,
    pending = new Map(),
  },
) {
  requireState(Number.isSafeInteger(waitMs) && waitMs > 0);

  async function read(subject) {
    const row = await db
      .prepare(
        'SELECT revision,data,epoch FROM accounts JOIN identity ON subject=id WHERE subject=?',
      )
      .bind(subject)
      .first();
    requireState(row);
    return { subject, revision: row.revision, epoch: row.epoch, state: JSON.parse(row.data) };
  }
  async function save(account, action) {
    const { subject, revision, state, epoch } = account;
    // Test-only interleaving after verification, before the conditional D1 write.
    if (beforeSave) await beforeSave(action);
    const result = await db
      .prepare(
        `UPDATE accounts SET revision=revision+1,action=?,data=?
      WHERE subject=? AND revision=? AND EXISTS(SELECT 1 FROM identity WHERE id=? AND epoch=?) RETURNING revision`,
      )
      .bind(action, JSON.stringify(state), subject, revision, subject, epoch)
      .first('revision');
    requireState(result === revision + 1);
  }
  // Session is supplied by the test Host, never by the authenticator.
  async function begin(subject, session, action, parameter) {
    requireState(session);
    const account = await read(subject);
    const { state } = account;
    const keys = live(state);
    const registration = action === 'register' || action === 'recover';
    if (registration) {
      const ticket = action === 'register' ? state.invite : state.replacement;
      requireState(ticket && hash(parameter) === ticket.hash);
      if (action === 'register' && ticket.until <= now()) throw Error('invite-expired');
      requireState(ticket.until > now());
    } else {
      requireState(!state.frozen && ['login', 'rename', 'add', 'revoke'].includes(action));
      if (action === 'revoke')
        requireState(keys.length > 1 && keys.some((k) => k.id === parameter));
      requireState(keys.length > 0);
    }
    return issue(account, session, action, parameter, registration);
  }
  async function issue(account, session, action, target, registration) {
    const keys = live(account.state);
    const options = registration
      ? await generateRegistrationOptions({
          rpID,
          rpName: 'Open Editor Platform',
          userID: Buffer.from(account.state.handle, 'base64url'),
          userName: nameOf(account.state),
          userDisplayName: nameOf(account.state),
          authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
          timeout: ttl,
          excludeCredentials: keys.map(({ id }) => ({ id })),
        })
      : await generateAuthenticationOptions({
          rpID,
          userVerification: 'required',
          timeout: ttl,
          allowCredentials: keys
            .filter((k) => action !== 'revoke' || k.id !== target)
            .map(({ id }) => ({ id })),
        });
    if (pending instanceof Map)
      for (const [id, p] of pending) if (p.until <= now()) pending.delete(id);
    await pending.set(options.challenge, {
      subject: account.subject,
      revision: account.revision,
      epoch: account.epoch,
      session,
      action,
      target: action === 'rename' ? normalizeName(target) : action === 'revoke' ? target : null,
      registration,
      until: now() + ttl,
    });
    return { options, registration };
  }
  async function complete(subject, session, challenge, response) {
    const p = await pending.get(challenge);
    if (p?.discovery) {
      const owner = await db
        .prepare('SELECT subject FROM credential_owner WHERE id=?')
        .bind(response.id)
        .first('subject');
      requireState(owner && owner === subject);
    }
    requireState(
      p && (p.discovery || p.subject === subject) && p.session === session && p.until > now(),
    );
    await pending.delete(challenge);
    const account = await read(subject);
    const { state, revision, epoch } = account;
    if (p.discovery) requireState(!p.registration);
    else requireState(p.revision === revision && p.epoch === epoch);
    const input = {
      response,
      expectedOrigin: 'https://' + rpID,
      expectedRPID: rpID,
      expectedChallenge: challenge,
      requireUserVerification: true,
    };
    if (p.registration) {
      const result = await verifyRegistrationResponse(input);
      requireState(result.verified && result.registrationInfo.userVerified && p.until > now());
      if (p.action === 'register' && state.invite?.until <= now()) throw Error('invite-expired');
      if (p.action === 'register') requireState(state.invite);
      if (p.action === 'recover') {
        requireState(state.frozen && state.replacement?.until > now());
        for (const key of live(state)) key.revoked = now();
      }
      const { credential, credentialBackedUp } = result.registrationInfo;
      state.keys.push({
        id: credential.id,
        publicKey: Buffer.from(credential.publicKey).toString('base64url'),
        counter: credential.counter,
        backedUp: credentialBackedUp,
        created: now(),
      });
      delete state.invite;
      delete state.replacement;
      delete state.frozen;
      const recovery = p.action === 'add' ? undefined : random();
      if (recovery) state.recovery = hash(recovery);
      await save(account, p.action);
      return { id: credential.id, recovery };
    }
    const key = live(state).find((k) => k.id === response.id);
    requireState(key && !state.frozen && response.response.userHandle === state.handle);
    const auth = await verifyAuthenticationResponse({
      ...input,
      credential: {
        id: key.id,
        counter: key.counter,
        publicKey: Buffer.from(key.publicKey, 'base64url'),
      },
    });
    requireState(auth.verified && auth.authenticationInfo.userVerified && p.until > now());
    if (afterProof) await afterProof(subject, key.id);
    if (p.action === 'rename') state.displayName = normalizeName(p.target);
    key.counter = auth.authenticationInfo.newCounter;
    key.backedUp = auth.authenticationInfo.credentialBackedUp;
    key.lastUsed = now();
    if (p.action === 'revoke') {
      const target = live(state).find((k) => k.id === p.target);
      requireState(target && target.id !== key.id);
      target.revoked = now();
    }
    await save(account, ['rename', 'revoke'].includes(p.action) ? p.action : 'login');
    // Bind the second ceremony to the exact revision just reauthenticated.
    if (p.action === 'add')
      return issue({ ...account, revision: revision + 1 }, session, 'add', null, true);
    return ['login', 'rename'].includes(p.action) ? { subject, epoch } : null;
  }
  return {
    begin,
    async discover(session, action, parameter) {
      requireState(session && ['login', 'rename', 'add', 'revoke'].includes(action));
      const options = await generateAuthenticationOptions({
        rpID,
        userVerification: 'required',
        timeout: ttl,
        allowCredentials: [],
      });
      await pending.set(options.challenge, {
        session,
        discovery: true,
        action,
        target:
          action === 'rename' ? normalizeName(parameter) : action === 'revoke' ? parameter : null,
        registration: false,
        until: now() + ttl,
      });
      return { options, registration: false };
    },
    complete,
    async invite(subject) {
      const code = random();
      const state = {
        handle: random(),
        keys: [],
        invite: { hash: hash(code), until: now() + ttl },
      };
      await db.batch([
        db.prepare('INSERT INTO identity VALUES (?,1)').bind(subject),
        db
          .prepare("INSERT INTO accounts VALUES (?,0,'invite',?)")
          .bind(subject, JSON.stringify(state)),
      ]);
      return code;
    },
    async freeze(subject, code, proof) {
      const account = await read(subject);
      const { state } = account;
      requireState(
        !state.frozen &&
          state.recovery === hash(code) &&
          (await verifySeparateProof(subject, proof)),
      );
      delete state.recovery;
      state.frozen = { id: random(), until: now() + waitMs };
      await save(account, 'freeze');
      return state.frozen.id;
    },
    async cancel(subject, id, proof) {
      const account = await read(subject);
      requireState(
        account.state.frozen &&
          account.state.frozen.id === id &&
          (await verifySeparateProof(subject, proof)),
      );
      delete account.state.frozen;
      delete account.state.replacement;
      await save(account, 'cancel');
    },
    async replacement(subject, id, approval) {
      const account = await read(subject);
      const { state } = account;
      requireState(
        state.frozen &&
          state.frozen.id === id &&
          now() >= state.frozen.until &&
          (await approve(subject, id, approval)),
      );
      const code = random();
      state.replacement = { hash: hash(code), until: now() + ttl };
      await save(account, 'approve');
      return code;
    },
  };
}
