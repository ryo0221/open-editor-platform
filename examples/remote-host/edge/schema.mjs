const schema = [
  'CREATE TABLE identity(id TEXT PRIMARY KEY, epoch INTEGER NOT NULL) STRICT',
  'CREATE TABLE identity_hold(subject TEXT PRIMARY KEY REFERENCES identity) STRICT',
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
