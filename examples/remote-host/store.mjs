import { DatabaseSync } from 'node:sqlite';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { Buffer } from 'node:buffer';
import { check } from './isolation.mjs';

export function signer(secret) {
  check(secret.length >= 32, 'missing-store-key');
  return (...data) => createHmac('sha256', secret).update(JSON.stringify(data)).digest('base64url');
}

// One SQLite transaction covers the version, its current pointer, the decision
// and the retry receipt. Never hold a transaction open across a worker await.
export function openStore(path, secret) {
  const sign = signer(secret);
  const db = new DatabaseSync(path);
  db.exec(`PRAGMA busy_timeout=1500;
    CREATE TABLE IF NOT EXISTS entries (
      owner TEXT, collection TEXT, id TEXT, body TEXT NOT NULL, tag TEXT NOT NULL,
      PRIMARY KEY(owner,collection,id)
    ) STRICT;`);
  const unpack = (owner, collection, { id, body, tag }) => {
    const mac = sign('entry', owner, collection, id, body);
    check(
      mac.length === tag.length && timingSafeEqual(Buffer.from(tag), Buffer.from(mac)),
      'invalid-record',
      409,
    );
    return JSON.parse(body);
  };
  return {
    sign,
    get(owner, collection, id) {
      const row = db
        .prepare('SELECT id,body,tag FROM entries WHERE owner=? AND collection=? AND id=?')
        .get(owner, collection, id);
      return row && unpack(owner, collection, row);
    },
    page(owner, collection, offset, scope) {
      return db
        .prepare(
          `SELECT id,body,tag FROM entries WHERE owner=? AND collection=?
        AND (? OR id IN (SELECT value FROM json_each(?))) ORDER BY rowid LIMIT 21 OFFSET ?`,
        )
        .all(owner, collection, Number(scope === '*'), JSON.stringify(scope), offset)
        .map((row) => {
          const value = unpack(owner, collection, row);
          return collection === 'proposal' ? { ...value, proposalId: row.id } : value;
        });
    },
    put(owner, collection, id, value) {
      const body = JSON.stringify(value);
      const update =
        collection === 'head' || collection === 'proposal'
          ? ' ON CONFLICT(owner,collection,id) DO UPDATE SET body=excluded.body, tag=excluded.tag'
          : '';
      db.prepare('INSERT INTO entries VALUES (?,?,?,?,?)' + update).run(
        owner,
        collection,
        id,
        body,
        sign('entry', owner, collection, id, body),
      );
    },
    atomic(fn) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const result = fn();
        db.exec('COMMIT');
        return result;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
    close() {
      db.close();
    },
  };
}
