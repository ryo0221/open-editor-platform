// Minimal D1 contract fixture. The caller supplies verified subjects, fixed
// request hashes and measured resources. It cannot select the billing class.
const schema = [
  'CREATE TABLE identity(id TEXT PRIMARY KEY, epoch INTEGER NOT NULL) STRICT',
  `CREATE TABLE entitlement(
     subject TEXT REFERENCES identity, product TEXT, epoch INTEGER NOT NULL, enabled INTEGER NOT NULL,
     PRIMARY KEY(subject,product)) STRICT`,
  `CREATE TABLE access_grant(
     id TEXT PRIMARY KEY, subject TEXT, product TEXT, active INTEGER NOT NULL,
     FOREIGN KEY(subject,product) REFERENCES entitlement(subject,product)) STRICT`,
  `CREATE TABLE artifact(
     id TEXT PRIMARY KEY, owner TEXT REFERENCES identity, product TEXT, head INTEGER NOT NULL) STRICT`,
  `CREATE TABLE usage(
     attempt TEXT PRIMARY KEY, subject TEXT, product TEXT, request TEXT, digest TEXT,
     class TEXT NOT NULL CHECK(class IN ('normal','heavy')), cpuUs INTEGER NOT NULL CHECK(cpuUs>=0),
     wallMs INTEGER NOT NULL CHECK(wallMs>=0), peakKiB INTEGER NOT NULL CHECK(peakKiB>0),
     ok INTEGER NOT NULL, fingerprint TEXT NOT NULL,
     FOREIGN KEY(subject,product) REFERENCES entitlement(subject,product)) STRICT`,
  `CREATE TABLE outcome(
     attempt TEXT PRIMARY KEY REFERENCES usage,
     result TEXT NOT NULL CHECK(result IN ('saved','duplicate','conflict','refused','failed'))) STRICT`,
  `CREATE TABLE receipt(
     subject TEXT, product TEXT, request TEXT, digest TEXT, attempt TEXT UNIQUE REFERENCES usage,
     artifact TEXT REFERENCES artifact, version INTEGER NOT NULL,
     PRIMARY KEY(subject,product,request), UNIQUE(artifact,version)) STRICT`,
  `CREATE TRIGGER advance AFTER INSERT ON receipt BEGIN
      UPDATE artifact SET head=NEW.version WHERE id=NEW.artifact AND head=NEW.version-1;
      SELECT CASE WHEN changes()!=1 THEN RAISE(ABORT,'stale') END;
    END`,
];
export async function setup(db) {
  await db.batch(schema.map((sql) => db.prepare(sql)));
}
// A receipt never substitutes for current authority. Check ownership and both
// epochs before reporting an earlier version, even for an identical retry.
function decision(job) {
  const {
    subject,
    product,
    request,
    digest,
    id,
    base,
    identityEpoch,
    productEpoch,
    delegation,
    expiresAt,
  } = job;
  return {
    sql: `SELECT CASE
      WHEN r.request IS NOT NULL THEN CASE
        WHEN r.digest=? AND r.artifact=a.id AND r.version=? THEN 'duplicate'
        ELSE 'conflict' END
      WHEN a.head=? THEN 'ready'
      ELSE 'refused' END AS result, r.version
      FROM identity i JOIN entitlement e ON e.subject=i.id
      JOIN artifact a ON a.owner=i.id AND a.product=e.product
      JOIN access_grant g ON g.subject=i.id AND g.product=e.product
      LEFT JOIN receipt r ON r.subject=i.id AND r.product=e.product AND r.request=?
      WHERE g.active=1 AND g.id=? AND unixepoch()<? AND i.id=? AND i.epoch=?
        AND e.product=? AND e.epoch=? AND e.enabled=1 AND a.id=?`,
    args: [
      digest,
      base + 1,
      base,
      request,
      delegation,
      expiresAt,
      subject,
      identityEpoch,
      product,
      productEpoch,
      id,
    ],
  };
}
function response(row) {
  const result = row?.result ?? 'refused';
  return result === 'duplicate' ? { result, version: row.version } : { result };
}
// Before dispatch. Only 'ready' requires work and a new attempt ID.
export async function lookup(db, job) {
  const { sql, args } = decision(job);
  return response(
    await db
      .prepare(sql)
      .bind(...args)
      .first(),
  );
}

export async function finish(db, job, measurement) {
  const { attempt, subject, product, request, digest, id, base, identityEpoch, productEpoch } = job;
  const { cpuUs, wallMs, peakKiB, ok } = measurement;
  if (
    typeof ok !== 'boolean' ||
    ![cpuUs, wallMs, peakKiB, job.expiresAt].every(Number.isSafeInteger)
  )
    throw Error('invalid measurement or expiry');
  if (!Number.isSafeInteger(job.operations) || job.operations < 1 || job.operations > 100)
    throw Error('invalid operation count');
  const bucket = job.operations > 10 ? 'heavy' : 'normal';
  const fingerprint = JSON.stringify([
    subject,
    product,
    request,
    digest,
    id,
    base,
    identityEpoch,
    productEpoch,
    job.delegation,
    job.expiresAt,
    job.operations,
    cpuUs,
    wallMs,
    peakKiB,
    ok,
  ]);
  // Persist measured work first. An attempt without an outcome needs recovery.
  await db
    .prepare(
      `INSERT INTO usage VALUES(?,?,?,?,?,?,?,?,?,?,?)
     ON CONFLICT(attempt) DO NOTHING`,
    )
    .bind(
      attempt,
      subject,
      product,
      request,
      digest,
      bucket,
      cpuUs,
      wallMs,
      peakKiB,
      Number(ok),
      fingerprint,
    )
    .run();
  const { sql, args } = decision(job);
  const [recorded, , outcome, current] = await db.batch([
    db
      .prepare(
        `INSERT INTO outcome
      SELECT attempt, CASE WHEN ok=0 THEN 'failed'
        ELSE COALESCE((SELECT CASE result WHEN 'ready' THEN 'saved' ELSE result END FROM (${sql})), 'refused') END
      FROM usage WHERE attempt=? AND fingerprint=?
      ON CONFLICT(attempt) DO NOTHING`,
      )
      .bind(...args, attempt, fingerprint),
    db
      .prepare(
        `INSERT INTO receipt SELECT subject,product,request,digest,attempt,?,?
      FROM usage JOIN outcome USING(attempt) WHERE attempt=? AND fingerprint=? AND result='saved'
      AND NOT EXISTS(SELECT 1 FROM receipt r WHERE r.attempt=usage.attempt)`,
      )
      .bind(id, base + 1, attempt, fingerprint),
    db
      .prepare(
        'SELECT result FROM usage JOIN outcome USING(attempt) WHERE attempt=? AND fingerprint=?',
      )
      .bind(attempt, fingerprint),
    db.prepare(sql).bind(...args),
  ]);
  const result = outcome.results[0]?.result;
  if (!result) throw Error('attempt mismatch');
  if (result === 'saved' && recorded.meta.changes === 1) return { result, version: base + 1 };
  if (result === 'saved' || result === 'duplicate' || result === 'conflict')
    return response(current.results[0]);
  return { result };
}
