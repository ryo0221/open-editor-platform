-- Operators submit one command at a time through the database administration
-- channel. The slot ledger, not this mailbox, determines whether a job can run.
CREATE TABLE slot_command (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  op TEXT NOT NULL CHECK(op IN ('pause','status','reconcile','resume')),
  attempt TEXT,
  generation INTEGER,
  requested INTEGER NOT NULL DEFAULT(unixepoch()),
  reply TEXT,
  CHECK ((op='reconcile') = (attempt IS NOT NULL)),
  CHECK ((op IN ('resume','reconcile')) = (generation IS NOT NULL))
) STRICT;

CREATE UNIQUE INDEX one_slot_command ON slot_command((1)) WHERE reply IS NULL;
