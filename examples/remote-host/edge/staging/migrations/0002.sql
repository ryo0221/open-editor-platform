CREATE TABLE storage_event (
  attempt TEXT PRIMARY KEY, subject TEXT NOT NULL, revision INTEGER NOT NULL,
  bytes INTEGER NOT NULL CHECK(bytes>0 AND bytes<=1048576),
  FOREIGN KEY(subject,revision) REFERENCES host_event(subject,revision) DEFERRABLE INITIALLY DEFERRED,
  UNIQUE(subject,revision)
) STRICT;

CREATE TRIGGER publication_needs_storage BEFORE INSERT ON host_event
WHEN NOT EXISTS (SELECT 1 FROM storage_event WHERE subject=NEW.subject AND revision=NEW.revision)
BEGIN
  SELECT RAISE(ABORT, 'missing_storage_event');
END;
