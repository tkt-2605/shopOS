-- Fields of the shop's own (foundation release, schema review f11).
--
-- A tailor wants a measurement on a customer, a hardware shop a size on an
-- item, a wholesaler a vehicle number on a bill. There was nowhere to put
-- any of it but the name. This lays the place: `custom_fields` says what a
-- field is called, what it holds and which kind of record it is on, and an
-- `extra` column of JSON on items, customers, suppliers and bills holds the
-- values, keyed by the field's id. The screens come with the feature.
--
-- Neither the record kinds nor the value kinds are a CHECK: a fixed list in
-- the schema is the thing the foundation release is taking out (f8). The
-- service holds them to its own lists (`domain/customFields.ts`).
--
-- Additive. A till below 091 skips `custom_fields` records and has no `extra`
-- column; sync writes only the columns a row carries, so an item it edits and
-- sends back leaves the values a newer till holds as they were
-- (`sync/record.ts`, upsert).

CREATE TABLE custom_fields (
  id          TEXT PRIMARY KEY,
  -- Which kind of record: products, customers, suppliers or bills.
  entity      TEXT NOT NULL,
  name        TEXT NOT NULL,
  -- text, number, date, yes_no or choice.
  kind        TEXT NOT NULL,
  -- For a choice: the choices, as a JSON array of strings.
  choices     TEXT,
  sort        INTEGER NOT NULL DEFAULT 0,
  is_active   INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL,
  rev         INTEGER NOT NULL DEFAULT 1,
  origin_id   TEXT
) STRICT;

CREATE INDEX idx_custom_fields_entity ON custom_fields(entity);

ALTER TABLE products ADD COLUMN extra TEXT;
ALTER TABLE customers ADD COLUMN extra TEXT;
ALTER TABLE suppliers ADD COLUMN extra TEXT;
ALTER TABLE bills ADD COLUMN extra TEXT;

CREATE TRIGGER bump_rev_custom_fields AFTER UPDATE ON custom_fields FOR EACH ROW
WHEN NEW.rev = OLD.rev AND (SELECT applying FROM sync_state WHERE id = 1) = 0
BEGIN
  UPDATE custom_fields SET rev = OLD.rev + 1 WHERE rowid = NEW.rowid;
END;

CREATE TRIGGER feed_custom_fields_ins AFTER INSERT ON custom_fields FOR EACH ROW
WHEN (SELECT applying FROM sync_state WHERE id = 1) = 0
BEGIN
  DELETE FROM change_feed WHERE table_name = 'custom_fields' AND row_id = NEW.id;
  INSERT INTO change_feed (table_name, row_id, op, at)
  VALUES ('custom_fields', NEW.id, 'upsert', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
END;

CREATE TRIGGER feed_custom_fields_upd AFTER UPDATE ON custom_fields FOR EACH ROW
WHEN (SELECT applying FROM sync_state WHERE id = 1) = 0
BEGIN
  DELETE FROM change_feed WHERE table_name = 'custom_fields' AND row_id = NEW.id;
  INSERT INTO change_feed (table_name, row_id, op, at)
  VALUES ('custom_fields', NEW.id, 'upsert', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
END;

CREATE TRIGGER feed_custom_fields_del AFTER DELETE ON custom_fields FOR EACH ROW
WHEN (SELECT applying FROM sync_state WHERE id = 1) = 0
BEGIN
  DELETE FROM change_feed WHERE table_name = 'custom_fields' AND row_id = OLD.id;
  INSERT INTO change_feed (table_name, row_id, op, at, deleted_rev)
  VALUES ('custom_fields', OLD.id, 'delete', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), OLD.rev);
END;
