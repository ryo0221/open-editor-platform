-- Keep existing receipts. Legacy UTC consumption remains charged in SLOTS.
DROP TRIGGER publication_needs_storage;

ALTER TABLE storage_event RENAME TO previous_storage_event;

CREATE TABLE storage_event (
  attempt TEXT PRIMARY KEY, subject TEXT NOT NULL, revision INTEGER NOT NULL,
  bytes INTEGER NOT NULL CHECK(bytes>0 AND bytes<=6291456),
  FOREIGN KEY(subject,revision) REFERENCES host_event(subject,revision) DEFERRABLE INITIALLY DEFERRED,
  UNIQUE(subject,revision)
) STRICT;

INSERT INTO storage_event SELECT * FROM previous_storage_event;

DROP TABLE previous_storage_event;

CREATE TABLE storage_hold (
  attempt TEXT PRIMARY KEY, subject TEXT NOT NULL, day TEXT NOT NULL, month TEXT NOT NULL,
  ceiling INTEGER NOT NULL CHECK(ceiling>0 AND ceiling<=6291456),
  charged INTEGER NOT NULL CHECK(charged>=0 AND charged<=ceiling),
  state TEXT NOT NULL CHECK(state IN ('reserved','settled','unused'))
) STRICT;

CREATE INDEX storage_month ON storage_hold(month,subject,day,charged);

CREATE TRIGGER settle_storage AFTER INSERT ON storage_event BEGIN
  UPDATE storage_hold SET state='settled', charged=NEW.bytes
    WHERE attempt=NEW.attempt AND subject=NEW.subject AND state='reserved' AND NEW.bytes<=ceiling;
  SELECT CASE WHEN changes()!=1 THEN RAISE(ABORT, 'missing_storage_hold') END;
END;

CREATE TRIGGER publication_needs_storage BEFORE INSERT ON host_event
WHEN NOT EXISTS (SELECT 1 FROM storage_event WHERE subject=NEW.subject AND revision=NEW.revision)
BEGIN
  SELECT RAISE(ABORT, 'missing_storage_event');
END;

CREATE TABLE body_object (
  name TEXT PRIMARY KEY, touched INTEGER NOT NULL, state TEXT NOT NULL
    CHECK(state IN ('staged','live','deleting'))
) STRICT;

CREATE INDEX orphan_age ON body_object(state,touched);
