-- shopos: rebuilds a parent table
--
-- Batch links that cannot go wrong (foundation release, f1 and f2).
--
-- `stock_entry_batches.item_id` named a purchase line with no foreign key, so
-- an edited purchase could leave it on nothing; and nothing stopped a batch of
-- one item being named on a line of another -- on a purchase line, a bill line
-- or a stock movement. This gives the first its link and the other three a
-- guard.
--
-- ## Rows already pointing at nothing
--
-- Deleted first, or the link below would refuse the whole upgrade over one
-- stray row (`RebuildBrokeLinksError`). They do nothing today: the only reader
-- (`submitStockEntry`, `cancelStockEntry`) finds a line's batch through the
-- line, and a row whose line is gone, or is another entry's, is never found.
-- The Problems page has listed them as faults since 089 (`pointsAtNothing`).
-- Inside the `applying` bracket, as 082 did: every till removes the same rows
-- from the same state, and feeding it would make news of a tidy-up.
--
-- ## The guard
--
-- A trigger, not a key: the batch's item is a column of another table. It
-- fires only when both rows are here, so a merge that brings a line before its
-- batch is not refused for the order the rows arrived in; and a row the guard
-- does refuse in a merge is set aside on its own (`sync/apply.ts`, slow pass)
-- rather than stopping the round.
--
-- Breaking: a till below this would take a line naming another item's batch.

UPDATE sync_state SET applying = 1 WHERE id = 1;

DELETE FROM stock_entry_batches
 WHERE NOT EXISTS (
   SELECT 1 FROM stock_entry_items i
    WHERE i.id = stock_entry_batches.item_id AND i.entry_id = stock_entry_batches.entry_id
 );

UPDATE sync_state SET applying = 0 WHERE id = 1;

-- stock_entry_batches
CREATE TABLE stock_entry_batches_new (
  id        TEXT PRIMARY KEY,
  entry_id  TEXT NOT NULL REFERENCES stock_entries(id) ON DELETE CASCADE,
  item_id   TEXT NOT NULL REFERENCES stock_entry_items(id) ON DELETE CASCADE,
  batch_id  TEXT NOT NULL REFERENCES batches(id)
) STRICT;
INSERT INTO stock_entry_batches_new SELECT * FROM stock_entry_batches;
DROP TABLE stock_entry_batches;
ALTER TABLE stock_entry_batches_new RENAME TO stock_entry_batches;

CREATE INDEX idx_stock_entry_batches_batch ON stock_entry_batches(batch_id);
CREATE INDEX idx_stock_entry_batches_entry ON stock_entry_batches(entry_id);

CREATE TRIGGER feed_stock_entry_batches_del AFTER DELETE ON stock_entry_batches FOR EACH ROW
WHEN (SELECT applying FROM sync_state WHERE id = 1) = 0
BEGIN
  DELETE FROM change_feed WHERE table_name = 'stock_entries' AND row_id = OLD.entry_id;
  INSERT INTO change_feed (table_name, row_id, op, at)
  VALUES ('stock_entries', OLD.entry_id, 'upsert', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
  UPDATE stock_entries SET rev = rev + 1 WHERE id = OLD.entry_id;
END;

CREATE TRIGGER feed_stock_entry_batches_ins AFTER INSERT ON stock_entry_batches FOR EACH ROW
WHEN (SELECT applying FROM sync_state WHERE id = 1) = 0
BEGIN
  DELETE FROM change_feed WHERE table_name = 'stock_entries' AND row_id = NEW.entry_id;
  INSERT INTO change_feed (table_name, row_id, op, at)
  VALUES ('stock_entries', NEW.entry_id, 'upsert', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
  UPDATE stock_entries SET rev = rev + 1 WHERE id = NEW.entry_id;
END;

CREATE TRIGGER feed_stock_entry_batches_upd AFTER UPDATE ON stock_entry_batches FOR EACH ROW
WHEN (SELECT applying FROM sync_state WHERE id = 1) = 0
BEGIN
  DELETE FROM change_feed WHERE table_name = 'stock_entries' AND row_id = NEW.entry_id;
  INSERT INTO change_feed (table_name, row_id, op, at)
  VALUES ('stock_entries', NEW.entry_id, 'upsert', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
  UPDATE stock_entries SET rev = rev + 1 WHERE id = NEW.entry_id;
END;

CREATE INDEX idx_stock_entry_batches_item ON stock_entry_batches(item_id);

-- A batch belongs to one item, and a line names only its own item's.

CREATE TRIGGER stock_entry_batches_same_item_ins BEFORE INSERT ON stock_entry_batches FOR EACH ROW
WHEN EXISTS (
  SELECT 1 FROM stock_entry_items i JOIN batches b ON b.id = NEW.batch_id
   WHERE i.id = NEW.item_id AND b.product_id <> i.product_id
)
BEGIN SELECT RAISE(ABORT, 'stock_entry_batches: the batch is another item''s'); END;

CREATE TRIGGER stock_entry_batches_same_item_upd BEFORE UPDATE ON stock_entry_batches FOR EACH ROW
WHEN EXISTS (
  SELECT 1 FROM stock_entry_items i JOIN batches b ON b.id = NEW.batch_id
   WHERE i.id = NEW.item_id AND b.product_id <> i.product_id
)
BEGIN SELECT RAISE(ABORT, 'stock_entry_batches: the batch is another item''s'); END;

CREATE TRIGGER bill_items_same_item_batch_ins BEFORE INSERT ON bill_items FOR EACH ROW
WHEN NEW.batch_id IS NOT NULL AND EXISTS (
  SELECT 1 FROM batches b WHERE b.id = NEW.batch_id AND b.product_id <> NEW.product_id
)
BEGIN SELECT RAISE(ABORT, 'bill_items: the batch is another item''s'); END;

CREATE TRIGGER bill_items_same_item_batch_upd BEFORE UPDATE OF batch_id, product_id ON bill_items FOR EACH ROW
WHEN NEW.batch_id IS NOT NULL AND EXISTS (
  SELECT 1 FROM batches b WHERE b.id = NEW.batch_id AND b.product_id <> NEW.product_id
)
BEGIN SELECT RAISE(ABORT, 'bill_items: the batch is another item''s'); END;

CREATE TRIGGER batch_movements_same_item_ins BEFORE INSERT ON batch_movements FOR EACH ROW
WHEN EXISTS (
  SELECT 1 FROM batches b WHERE b.id = NEW.batch_id AND b.product_id <> NEW.product_id
)
BEGIN SELECT RAISE(ABORT, 'batch_movements: the batch is another item''s'); END;

CREATE TRIGGER batch_movements_same_item_upd BEFORE UPDATE OF batch_id, product_id ON batch_movements FOR EACH ROW
WHEN EXISTS (
  SELECT 1 FROM batches b WHERE b.id = NEW.batch_id AND b.product_id <> NEW.product_id
)
BEGIN SELECT RAISE(ABORT, 'batch_movements: the batch is another item''s'); END;
