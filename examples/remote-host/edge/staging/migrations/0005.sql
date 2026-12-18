-- Preserve command history, sequence numbers and any pending command.
ALTER TABLE slot_command RENAME TO previous_slot_command;

CREATE TABLE slot_command (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  op TEXT NOT NULL CHECK(op IN ('pause','status','reconcile','resume','abandon')),
  attempt TEXT,
  generation INTEGER,
  requested INTEGER NOT NULL DEFAULT(unixepoch()),
  reply TEXT,
  CHECK ((op IN ('reconcile','abandon')) = (attempt IS NOT NULL)),
  CHECK ((op IN ('resume','reconcile','abandon')) = (generation IS NOT NULL))
) STRICT;

INSERT INTO slot_command SELECT * FROM previous_slot_command;

DROP TABLE previous_slot_command;

CREATE UNIQUE INDEX one_slot_command ON slot_command((1)) WHERE reply IS NULL;
