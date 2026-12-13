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
     result TEXT NOT NULL CHECK(result IN ('saved','refused','failed')),
     FOREIGN KEY(subject,product) REFERENCES entitlement(subject,product)) STRICT`,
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
// One transaction records actual work even when the old authority or base is
// no longer usable. Only a new, permitted request can advance the version.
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
  const rows = await db.batch([
    db
      .prepare(
        `INSERT INTO usage(attempt,subject,product,request,digest,class,cpuUs,wallMs,peakKiB,result)
     SELECT ?,?,?,?,?,?,?,?,?, CASE WHEN ?=0 THEN 'failed' WHEN EXISTS(
       SELECT 1 FROM identity i JOIN entitlement e ON e.subject=i.id JOIN artifact a ON a.owner=i.id AND a.product=e.product
       JOIN access_grant g ON g.subject=i.id AND g.product=e.product
       WHERE g.active=1 AND g.id=? AND unixepoch()<? AND i.id=? AND i.epoch=? AND e.product=? AND e.epoch=? AND e.enabled=1 AND a.id=? AND a.head=?
     ) AND NOT EXISTS(SELECT 1 FROM receipt WHERE subject=? AND product=? AND request=?) THEN 'saved'
       ELSE 'refused' END`,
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
        job.delegation,
        job.expiresAt,
        subject,
        identityEpoch,
        product,
        productEpoch,
        id,
        base,
        subject,
        product,
        request,
      ),
    db
      .prepare(
        `INSERT INTO receipt SELECT subject,product,request,digest,attempt,?,?
      FROM usage WHERE attempt=? AND result='saved'`,
      )
      .bind(id, base + 1, attempt),
    db.prepare('SELECT result FROM usage WHERE attempt=?').bind(attempt),
  ]);
  return rows[2].results[0].result;
}
