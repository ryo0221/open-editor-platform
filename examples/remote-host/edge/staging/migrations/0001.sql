CREATE TABLE host_entry(owner TEXT REFERENCES identity, collection TEXT, id TEXT, body TEXT NOT NULL,
     tag TEXT NOT NULL, PRIMARY KEY(owner,collection,id)) STRICT;

CREATE TABLE host_event(subject TEXT REFERENCES identity, revision INTEGER, actor TEXT NOT NULL,
     action TEXT NOT NULL, artifact TEXT NOT NULL, request TEXT NOT NULL,
     allowed INTEGER NOT NULL CONSTRAINT publication_authorized CHECK(allowed=1),
     at INTEGER NOT NULL DEFAULT(unixepoch()), PRIMARY KEY(subject,revision), UNIQUE(subject,actor,request)) STRICT;

CREATE TABLE web_session(id TEXT PRIMARY KEY, digest TEXT UNIQUE NOT NULL,subject TEXT REFERENCES identity,
     identityEpoch INTEGER NOT NULL, productEpoch INTEGER NOT NULL, expires INTEGER NOT NULL) STRICT;

CREATE TABLE identity(id TEXT PRIMARY KEY, epoch INTEGER NOT NULL) STRICT;

CREATE TABLE identity_hold(subject TEXT PRIMARY KEY REFERENCES identity) STRICT;

CREATE TABLE entitlement(
     subject TEXT REFERENCES identity, product TEXT, epoch INTEGER NOT NULL, enabled INTEGER NOT NULL,
     PRIMARY KEY(subject,product)) STRICT;

CREATE TABLE access_grant(
     id TEXT PRIMARY KEY, subject TEXT, product TEXT, active INTEGER NOT NULL,
     FOREIGN KEY(subject,product) REFERENCES entitlement(subject,product)) STRICT;

CREATE TABLE artifact(
     id TEXT PRIMARY KEY, owner TEXT REFERENCES identity, product TEXT, head INTEGER NOT NULL) STRICT;

CREATE TABLE usage(
     attempt TEXT PRIMARY KEY, subject TEXT, product TEXT, request TEXT, digest TEXT,
     class TEXT NOT NULL CHECK(class IN ('normal','heavy')), cpuUs INTEGER NOT NULL CHECK(cpuUs>=0),
     wallMs INTEGER NOT NULL CHECK(wallMs>=0), peakKiB INTEGER NOT NULL CHECK(peakKiB>0),
     ok INTEGER NOT NULL, fingerprint TEXT NOT NULL,
     FOREIGN KEY(subject,product) REFERENCES entitlement(subject,product)) STRICT;

CREATE TABLE outcome(
     attempt TEXT PRIMARY KEY REFERENCES usage,
     result TEXT NOT NULL CHECK(result IN ('saved','duplicate','conflict','refused','failed'))) STRICT;

CREATE TABLE receipt(
     subject TEXT, product TEXT, request TEXT, digest TEXT, attempt TEXT UNIQUE REFERENCES usage,
     artifact TEXT REFERENCES artifact, version INTEGER NOT NULL,
     PRIMARY KEY(subject,product,request), UNIQUE(artifact,version)) STRICT;

CREATE TRIGGER advance AFTER INSERT ON receipt BEGIN
      UPDATE artifact SET head=NEW.version WHERE id=NEW.artifact AND head=NEW.version-1;
      SELECT CASE WHEN changes()!=1 THEN RAISE(ABORT,'stale') END;
    END;

CREATE TABLE accounts(subject TEXT PRIMARY KEY REFERENCES identity, revision INTEGER, action TEXT, data TEXT) STRICT;

CREATE TABLE credential_owner(id TEXT PRIMARY KEY, subject TEXT REFERENCES identity) STRICT;

CREATE TABLE notices(subject TEXT, revision INTEGER, action TEXT, PRIMARY KEY(subject,revision)) STRICT;

CREATE TRIGGER changed AFTER UPDATE ON accounts BEGIN
       INSERT INTO credential_owner SELECT json_extract(NEW.data,'$.keys[#-1].id'), NEW.subject
         WHERE NEW.action IN ('register','add','recover');
       UPDATE identity SET epoch=epoch+1 WHERE id=NEW.subject AND NEW.action IN ('revoke','freeze','cancel','recover');
       INSERT INTO identity_hold SELECT NEW.subject WHERE NEW.action='freeze';
       DELETE FROM identity_hold WHERE subject=NEW.subject AND NEW.action IN ('cancel','recover');
       INSERT INTO notices SELECT NEW.subject,NEW.revision,NEW.action WHERE NEW.action!='login';
    END;
