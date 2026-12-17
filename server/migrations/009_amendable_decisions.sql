-- migrate:no-fk
-- Version 0.10: a true / false match decision can be CHANGED by the maker while the case is still a draft or was referred back.
-- Nothing is overwritten: a change is a new row, the newest row is the current decision, and the earlier rows stay as the history.
-- The views below give the current decision; they are what every reader of decisions uses.

CREATE TABLE m02_decisions_new (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id),
  hit_id TEXT NOT NULL REFERENCES m02_hits(id),
  decision TEXT NOT NULL CHECK (decision IN ('TRUE_MATCH','FALSE_MATCH')),
  reason TEXT NOT NULL,
  actor_id TEXT,
  decided_at TEXT NOT NULL,
  carried_from TEXT,
  supersedes TEXT
);
INSERT INTO m02_decisions_new (id, org_id, hit_id, decision, reason, actor_id, decided_at, carried_from) SELECT id, org_id, hit_id, decision, reason, actor_id, decided_at, carried_from FROM m02_decisions ORDER BY rowid;
DROP TABLE m02_decisions;
ALTER TABLE m02_decisions_new RENAME TO m02_decisions;
CREATE INDEX m02_decisions_hit ON m02_decisions(hit_id);
CREATE TRIGGER m02_decisions_no_update BEFORE UPDATE ON m02_decisions BEGIN SELECT RAISE(ABORT, 'decisions are immutable'); END;
CREATE TRIGGER m02_decisions_no_delete BEFORE DELETE ON m02_decisions BEGIN SELECT RAISE(ABORT, 'decisions cannot be deleted'); END;
CREATE VIEW m02_current_decisions AS SELECT * FROM m02_decisions WHERE rowid IN (SELECT MAX(rowid) FROM m02_decisions GROUP BY hit_id);

CREATE TABLE m02_adverse_decisions_new (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id),
  media_id TEXT NOT NULL REFERENCES m02_adverse_media(id),
  decision TEXT NOT NULL CHECK (decision IN ('TRUE_MATCH','FALSE_MATCH')),
  reason TEXT NOT NULL,
  actor_id TEXT,
  decided_at TEXT NOT NULL,
  supersedes TEXT
);
INSERT INTO m02_adverse_decisions_new (id, org_id, media_id, decision, reason, actor_id, decided_at) SELECT id, org_id, media_id, decision, reason, actor_id, decided_at FROM m02_adverse_decisions ORDER BY rowid;
DROP TABLE m02_adverse_decisions;
ALTER TABLE m02_adverse_decisions_new RENAME TO m02_adverse_decisions;
CREATE INDEX m02_adverse_decisions_media ON m02_adverse_decisions(media_id);
CREATE TRIGGER m02_adverse_dec_no_update BEFORE UPDATE ON m02_adverse_decisions BEGIN SELECT RAISE(ABORT, 'decisions are immutable'); END;
CREATE TRIGGER m02_adverse_dec_no_delete BEFORE DELETE ON m02_adverse_decisions BEGIN SELECT RAISE(ABORT, 'decisions cannot be deleted'); END;
CREATE VIEW m02_adverse_current AS SELECT * FROM m02_adverse_decisions WHERE rowid IN (SELECT MAX(rowid) FROM m02_adverse_decisions GROUP BY media_id);
