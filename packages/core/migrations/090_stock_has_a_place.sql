-- Stock has a place (foundation release, schema review f10).
--
-- Every stock row said how much and when, never where. A shop with a godown,
-- a back room or a second branch had no way to say which, and adding a place
-- to the stock ledger later -- once there were rows that meant different
-- places -- would have been a change older tills could not sync across.
--
-- So it is laid now, while there is one place: a `locations` table with a
-- single row, Shop, and `location_id` on the two stock ledgers, every row
-- filled with it. Nothing reads it yet and nothing on screen changes; godowns
-- come later as rows here and screens, not as a migration.
--
-- No REFERENCES on the new columns: SQLite cannot add a referencing column
-- with a default to a table that has rows. The Problems page holds them to
-- `locations` instead (`pointsAtNothing.ts`).
--
-- Additive. A till below 090 sends stock rows without a place, and they land
-- as Shop -- true of every row while Shop is the only place there is. The
-- release that adds a second place has to raise the floor past 090 first, so
-- no till that cannot say "godown" is still writing stock (`REVIEWED_DEFAULTS`).

CREATE TABLE locations (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  is_active   INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL,
  rev         INTEGER NOT NULL DEFAULT 1,
  origin_id   TEXT
) STRICT;

-- Alike on every till, so the copies that meet in sync are the same row.
INSERT INTO locations (id, name, created_at, updated_at)
VALUES ('shop', 'Shop', '2026-12-08T00:00:00.000Z', '2026-12-08T00:00:00.000Z');

ALTER TABLE stock_ledger ADD COLUMN location_id TEXT NOT NULL DEFAULT 'shop';
ALTER TABLE batch_movements ADD COLUMN location_id TEXT NOT NULL DEFAULT 'shop';

CREATE TRIGGER bump_rev_locations AFTER UPDATE ON locations FOR EACH ROW
WHEN NEW.rev = OLD.rev AND (SELECT applying FROM sync_state WHERE id = 1) = 0
BEGIN
  UPDATE locations SET rev = OLD.rev + 1 WHERE rowid = NEW.rowid;
END;

CREATE TRIGGER feed_locations_ins AFTER INSERT ON locations FOR EACH ROW
WHEN (SELECT applying FROM sync_state WHERE id = 1) = 0
BEGIN
  DELETE FROM change_feed WHERE table_name = 'locations' AND row_id = NEW.id;
  INSERT INTO change_feed (table_name, row_id, op, at)
  VALUES ('locations', NEW.id, 'upsert', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
END;

CREATE TRIGGER feed_locations_upd AFTER UPDATE ON locations FOR EACH ROW
WHEN (SELECT applying FROM sync_state WHERE id = 1) = 0
BEGIN
  DELETE FROM change_feed WHERE table_name = 'locations' AND row_id = NEW.id;
  INSERT INTO change_feed (table_name, row_id, op, at)
  VALUES ('locations', NEW.id, 'upsert', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
END;

CREATE TRIGGER feed_locations_del AFTER DELETE ON locations FOR EACH ROW
WHEN (SELECT applying FROM sync_state WHERE id = 1) = 0
BEGIN
  DELETE FROM change_feed WHERE table_name = 'locations' AND row_id = OLD.id;
  INSERT INTO change_feed (table_name, row_id, op, at, deleted_rev)
  VALUES ('locations', OLD.id, 'delete', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), OLD.rev);
END;
