-- shopos: rebuilds a parent table
--
-- Ways to pay as rows, with cheque and bank transfer among them (foundation
-- release, f8; cheque and NEFT decided 8 Dec, into "UPI and bank transfers"
-- decided 9 Dec).
--
-- How a bill, a payment or a refund was paid was a CHECK list on three
-- tables. A new way to pay was a table rebuild, and an older till handed a
-- bill paid by cheque refused the row. `payment_methods` is the list now,
-- each naming the ledger account its money lands in, and the three columns
-- link to it. After this a new way to pay is a row, which travels with the
-- bills that use it.
--
-- Where each may be used stays the code's to say (`on_bills`, `on_payments`,
-- `on_refunds` carry it for the screens): credit and points are not a way to
-- settle the khata, and an adjustment is not something a customer hands over.
-- `account` is null only for an adjustment, which posts to opening balances
-- or write-offs as the payment says (`ledger/vouchers.ts`).
--
-- The rows are seeded before the triggers exist, with one fixed time, so every
-- till writes the same rows and none of them is fed as news (as 089 did).
--
-- The three tables are rebuilt with the first line of this file, which runs
-- it with foreign keys off and checks every link before it commits
-- (`db/migrate.ts`, KEYS_OFF): dropping `sales_returns` with keys on would
-- take its lines with it. Each CREATE is the table's own as it stood, with
-- the CHECK swapped for the link, and every index and trigger is put back as
-- it was, word for word.
--
-- Breaking: a till below this refuses a cheque at the CHECK.

CREATE TABLE payment_methods (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  account     TEXT REFERENCES accounts(id),
  on_bills    INTEGER NOT NULL DEFAULT 0 CHECK (on_bills IN (0, 1)),
  on_payments INTEGER NOT NULL DEFAULT 0 CHECK (on_payments IN (0, 1)),
  on_refunds  INTEGER NOT NULL DEFAULT 0 CHECK (on_refunds IN (0, 1)),
  built_in    INTEGER NOT NULL DEFAULT 0 CHECK (built_in IN (0, 1)),
  is_active   INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  sort        INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL,
  rev         INTEGER NOT NULL DEFAULT 1,
  origin_id   TEXT
) STRICT;

INSERT INTO payment_methods (id, name, account, on_bills, on_payments, on_refunds, built_in, sort, created_at, updated_at) VALUES
  ('cash', 'Cash', 'cash', 1, 1, 1, 1, 10, '2026-12-09T00:00:00.000Z', '2026-12-09T00:00:00.000Z'),
  ('upi', 'UPI', 'upi', 1, 1, 1, 1, 20, '2026-12-09T00:00:00.000Z', '2026-12-09T00:00:00.000Z'),
  ('card', 'Card', 'card', 1, 1, 1, 1, 30, '2026-12-09T00:00:00.000Z', '2026-12-09T00:00:00.000Z'),
  ('cheque', 'Cheque', 'upi', 1, 1, 1, 1, 40, '2026-12-09T00:00:00.000Z', '2026-12-09T00:00:00.000Z'),
  ('neft', 'Bank transfer', 'upi', 1, 1, 1, 1, 50, '2026-12-09T00:00:00.000Z', '2026-12-09T00:00:00.000Z'),
  ('credit', 'Credit', 'debtors', 1, 0, 1, 1, 60, '2026-12-09T00:00:00.000Z', '2026-12-09T00:00:00.000Z'),
  ('loyalty', 'Points', 'loyalty', 1, 0, 0, 1, 70, '2026-12-09T00:00:00.000Z', '2026-12-09T00:00:00.000Z'),
  ('adjustment', 'Adjustment', NULL, 0, 1, 0, 1, 80, '2026-12-09T00:00:00.000Z', '2026-12-09T00:00:00.000Z');

CREATE TRIGGER bump_rev_payment_methods AFTER UPDATE ON payment_methods FOR EACH ROW
WHEN NEW.rev = OLD.rev AND (SELECT applying FROM sync_state WHERE id = 1) = 0
BEGIN
  UPDATE payment_methods SET rev = OLD.rev + 1 WHERE rowid = NEW.rowid;
END;

CREATE TRIGGER feed_payment_methods_ins AFTER INSERT ON payment_methods FOR EACH ROW
WHEN (SELECT applying FROM sync_state WHERE id = 1) = 0
BEGIN
  DELETE FROM change_feed WHERE table_name = 'payment_methods' AND row_id = NEW.id;
  INSERT INTO change_feed (table_name, row_id, op, at)
  VALUES ('payment_methods', NEW.id, 'upsert', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
END;

CREATE TRIGGER feed_payment_methods_upd AFTER UPDATE ON payment_methods FOR EACH ROW
WHEN (SELECT applying FROM sync_state WHERE id = 1) = 0
BEGIN
  DELETE FROM change_feed WHERE table_name = 'payment_methods' AND row_id = NEW.id;
  INSERT INTO change_feed (table_name, row_id, op, at)
  VALUES ('payment_methods', NEW.id, 'upsert', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
END;

CREATE TRIGGER feed_payment_methods_del AFTER DELETE ON payment_methods FOR EACH ROW
WHEN (SELECT applying FROM sync_state WHERE id = 1) = 0
BEGIN
  DELETE FROM change_feed WHERE table_name = 'payment_methods' AND row_id = OLD.id;
  INSERT INTO change_feed (table_name, row_id, op, at, deleted_rev)
  VALUES ('payment_methods', OLD.id, 'delete', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), OLD.rev);
END;

-- bill_payments
CREATE TABLE bill_payments_new (
  id         TEXT PRIMARY KEY,
  bill_id    TEXT NOT NULL REFERENCES bills(id) ON DELETE CASCADE,
  method     TEXT NOT NULL REFERENCES payment_methods(id),
  amount     INTEGER NOT NULL CHECK (amount > 0),
  reference  TEXT
, tendered INTEGER CHECK (tendered IS NULL OR tendered >= 0)) STRICT;
INSERT INTO bill_payments_new SELECT * FROM bill_payments;
DROP TABLE bill_payments;
ALTER TABLE bill_payments_new RENAME TO bill_payments;

CREATE INDEX idx_bill_payments_bill ON bill_payments(bill_id);

CREATE TRIGGER feed_bill_payments_del AFTER DELETE ON bill_payments FOR EACH ROW
WHEN (SELECT applying FROM sync_state WHERE id = 1) = 0
 AND (SELECT docstatus FROM bills WHERE id = OLD.bill_id) <> 0
BEGIN
  DELETE FROM change_feed WHERE table_name = 'bills' AND row_id = OLD.bill_id;
  INSERT INTO change_feed (table_name, row_id, op, at)
  VALUES ('bills', OLD.bill_id, 'upsert', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
  UPDATE bills SET rev = rev + 1 WHERE id = OLD.bill_id;
END;

CREATE TRIGGER feed_bill_payments_ins AFTER INSERT ON bill_payments FOR EACH ROW
WHEN (SELECT applying FROM sync_state WHERE id = 1) = 0
 AND (SELECT docstatus FROM bills WHERE id = NEW.bill_id) <> 0
BEGIN
  DELETE FROM change_feed WHERE table_name = 'bills' AND row_id = NEW.bill_id;
  INSERT INTO change_feed (table_name, row_id, op, at)
  VALUES ('bills', NEW.bill_id, 'upsert', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
  UPDATE bills SET rev = rev + 1 WHERE id = NEW.bill_id;
END;

CREATE TRIGGER feed_bill_payments_upd AFTER UPDATE ON bill_payments FOR EACH ROW
WHEN (SELECT applying FROM sync_state WHERE id = 1) = 0
 AND (SELECT docstatus FROM bills WHERE id = NEW.bill_id) <> 0
BEGIN
  DELETE FROM change_feed WHERE table_name = 'bills' AND row_id = NEW.bill_id;
  INSERT INTO change_feed (table_name, row_id, op, at)
  VALUES ('bills', NEW.bill_id, 'upsert', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
  UPDATE bills SET rev = rev + 1 WHERE id = NEW.bill_id;
END;

-- payment_entries
CREATE TABLE payment_entries_new (
  id           TEXT PRIMARY KEY,
  doc_no       TEXT NOT NULL UNIQUE,
  docstatus    INTEGER NOT NULL DEFAULT 0 CHECK (docstatus IN (0, 1, 2)),
  amended_from TEXT REFERENCES payment_entries(id),
  party_type   TEXT NOT NULL CHECK (party_type IN ('customer', 'supplier')),
  customer_id  TEXT REFERENCES customers(id),
  supplier_id  TEXT REFERENCES suppliers(id),
  posting_date TEXT NOT NULL,
  method       TEXT NOT NULL REFERENCES payment_methods(id),
  amount       INTEGER NOT NULL CHECK (amount > 0),
  reference    TEXT,
  notes        TEXT,
  created_by   TEXT NOT NULL REFERENCES users(id),
  rev          INTEGER NOT NULL DEFAULT 1,
  origin_id    TEXT,
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL, direction TEXT NOT NULL DEFAULT 'in'
  CHECK (direction IN ('in', 'out')),
  CHECK (
    (party_type = 'customer' AND customer_id IS NOT NULL AND supplier_id IS NULL) OR
    (party_type = 'supplier' AND supplier_id IS NOT NULL AND customer_id IS NULL)
  )
) STRICT;
INSERT INTO payment_entries_new SELECT * FROM payment_entries;
DROP TABLE payment_entries;
ALTER TABLE payment_entries_new RENAME TO payment_entries;

CREATE INDEX idx_payment_entries_amended_from ON payment_entries(amended_from);
CREATE INDEX idx_payment_entries_created_by ON payment_entries(created_by);
CREATE INDEX idx_payment_entries_customer ON payment_entries(customer_id);
CREATE INDEX idx_payment_entries_date          ON payment_entries(posting_date);
CREATE INDEX idx_payment_entries_refunds
  ON payment_entries (customer_id, posting_date)
  WHERE direction = 'out' AND customer_id IS NOT NULL;
CREATE INDEX idx_payment_entries_supplier ON payment_entries(supplier_id);

CREATE TRIGGER bump_rev_payment_entries AFTER UPDATE ON payment_entries FOR EACH ROW
WHEN NEW.rev = OLD.rev AND (SELECT applying FROM sync_state WHERE id = 1) = 0
BEGIN
  UPDATE payment_entries SET rev = OLD.rev + 1 WHERE rowid = NEW.rowid;
END;

CREATE TRIGGER check_payment_entries_ins BEFORE INSERT ON payment_entries FOR EACH ROW
WHEN NEW.posting_date NOT GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]-[0-3][0-9]'
BEGIN SELECT RAISE(ABORT, 'payment_entries: posting_date is YYYY-MM-DD'); END;

CREATE TRIGGER check_payment_entries_upd BEFORE UPDATE ON payment_entries FOR EACH ROW
WHEN NEW.posting_date NOT GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]-[0-3][0-9]'
BEGIN SELECT RAISE(ABORT, 'payment_entries: posting_date is YYYY-MM-DD'); END;

CREATE TRIGGER feed_payment_entries_del AFTER DELETE ON payment_entries FOR EACH ROW
WHEN (SELECT applying FROM sync_state WHERE id = 1) = 0
BEGIN
  DELETE FROM change_feed WHERE table_name = 'payment_entries' AND row_id = OLD.id;
  INSERT INTO change_feed (table_name, row_id, op, at, deleted_rev)
  VALUES ('payment_entries', OLD.id, 'delete', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), OLD.rev);
END;

CREATE TRIGGER feed_payment_entries_ins AFTER INSERT ON payment_entries FOR EACH ROW
WHEN (SELECT applying FROM sync_state WHERE id = 1) = 0
BEGIN
  DELETE FROM change_feed WHERE table_name = 'payment_entries' AND row_id = NEW.id;
  INSERT INTO change_feed (table_name, row_id, op, at)
  VALUES ('payment_entries', NEW.id, 'upsert', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
END;

CREATE TRIGGER feed_payment_entries_upd AFTER UPDATE ON payment_entries FOR EACH ROW
WHEN (SELECT applying FROM sync_state WHERE id = 1) = 0
BEGIN
  DELETE FROM change_feed WHERE table_name = 'payment_entries' AND row_id = NEW.id;
  INSERT INTO change_feed (table_name, row_id, op, at)
  VALUES ('payment_entries', NEW.id, 'upsert', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
END;

CREATE TRIGGER payment_entries_submitted_is_final BEFORE UPDATE ON payment_entries FOR EACH ROW
WHEN OLD.docstatus > 0 AND (
  NEW.docstatus < OLD.docstatus
  OR NEW.doc_no IS NOT OLD.doc_no
  OR NEW.posting_date IS NOT OLD.posting_date
  OR NEW.created_by IS NOT OLD.created_by
  OR NEW.amended_from IS NOT OLD.amended_from
  OR NEW.customer_id IS NOT OLD.customer_id
  OR NEW.amount IS NOT OLD.amount
)
BEGIN
  SELECT RAISE(ABORT, 'payment_entries: a submitted document is final; cancel it and raise a new one');
END;

-- sales_returns
CREATE TABLE sales_returns_new (
  id            TEXT PRIMARY KEY,
  doc_no        TEXT NOT NULL UNIQUE,
  docstatus     INTEGER NOT NULL DEFAULT 0 CHECK (docstatus IN (0, 1, 2)),
  amended_from  TEXT REFERENCES sales_returns(id),
  bill_id       TEXT NOT NULL REFERENCES bills(id),
  posting_date  TEXT NOT NULL,
  refund_total  INTEGER NOT NULL DEFAULT 0,
  tax_reversed  INTEGER NOT NULL DEFAULT 0,
  refund_method TEXT NOT NULL REFERENCES payment_methods(id),
  reason        TEXT,
  created_by    TEXT NOT NULL REFERENCES users(id),
  rev           INTEGER NOT NULL DEFAULT 1,
  origin_id     TEXT,
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
, refund_cash     INTEGER NOT NULL DEFAULT 0, points_restored INTEGER NOT NULL DEFAULT 0, points_removed  INTEGER NOT NULL DEFAULT 0, credit_note_id TEXT REFERENCES payment_entries(id)) STRICT;
INSERT INTO sales_returns_new SELECT * FROM sales_returns;
DROP TABLE sales_returns;
ALTER TABLE sales_returns_new RENAME TO sales_returns;

CREATE INDEX idx_sales_returns_amended_from ON sales_returns(amended_from);
CREATE INDEX idx_sales_returns_bill ON sales_returns(bill_id);
CREATE INDEX idx_sales_returns_created_by ON sales_returns(created_by);
CREATE INDEX idx_sales_returns_credit_note ON sales_returns(credit_note_id);
CREATE INDEX idx_sales_returns_date            ON sales_returns(posting_date);

CREATE TRIGGER bump_rev_sales_returns AFTER UPDATE ON sales_returns FOR EACH ROW
WHEN NEW.rev = OLD.rev AND (SELECT applying FROM sync_state WHERE id = 1) = 0
BEGIN
  UPDATE sales_returns SET rev = OLD.rev + 1 WHERE rowid = NEW.rowid;
END;

CREATE TRIGGER check_sales_returns_ins BEFORE INSERT ON sales_returns FOR EACH ROW
WHEN NEW.refund_total < 0 OR NEW.refund_cash < 0 OR NEW.points_restored < 0 OR NEW.points_removed < 0
  OR NEW.posting_date NOT GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]-[0-3][0-9]'
BEGIN SELECT RAISE(ABORT, 'sales_returns: refunds and points are not negative and posting_date is YYYY-MM-DD'); END;

CREATE TRIGGER check_sales_returns_upd BEFORE UPDATE ON sales_returns FOR EACH ROW
WHEN NEW.refund_total < 0 OR NEW.refund_cash < 0 OR NEW.points_restored < 0 OR NEW.points_removed < 0
  OR NEW.posting_date NOT GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]-[0-3][0-9]'
BEGIN SELECT RAISE(ABORT, 'sales_returns: refunds and points are not negative and posting_date is YYYY-MM-DD'); END;

CREATE TRIGGER feed_sales_returns_del AFTER DELETE ON sales_returns FOR EACH ROW
WHEN (SELECT applying FROM sync_state WHERE id = 1) = 0
 AND OLD.docstatus <> 0
BEGIN
  DELETE FROM change_feed WHERE table_name = 'sales_returns' AND row_id = OLD.id;
  INSERT INTO change_feed (table_name, row_id, op, at, deleted_rev)
  VALUES ('sales_returns', OLD.id, 'delete', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), OLD.rev);
END;

CREATE TRIGGER feed_sales_returns_ins AFTER INSERT ON sales_returns FOR EACH ROW
WHEN (SELECT applying FROM sync_state WHERE id = 1) = 0
 AND NEW.docstatus <> 0
BEGIN
  DELETE FROM change_feed WHERE table_name = 'sales_returns' AND row_id = NEW.id;
  INSERT INTO change_feed (table_name, row_id, op, at)
  VALUES ('sales_returns', NEW.id, 'upsert', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
END;

CREATE TRIGGER feed_sales_returns_upd AFTER UPDATE ON sales_returns FOR EACH ROW
WHEN (SELECT applying FROM sync_state WHERE id = 1) = 0
 AND NEW.docstatus <> 0
BEGIN
  DELETE FROM change_feed WHERE table_name = 'sales_returns' AND row_id = NEW.id;
  INSERT INTO change_feed (table_name, row_id, op, at)
  VALUES ('sales_returns', NEW.id, 'upsert', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
END;

CREATE TRIGGER sales_returns_submitted_is_final BEFORE UPDATE ON sales_returns FOR EACH ROW
WHEN OLD.docstatus > 0 AND (
  NEW.docstatus < OLD.docstatus
  OR NEW.doc_no IS NOT OLD.doc_no
  OR NEW.posting_date IS NOT OLD.posting_date
  OR NEW.created_by IS NOT OLD.created_by
  OR NEW.amended_from IS NOT OLD.amended_from
  OR NEW.bill_id IS NOT OLD.bill_id
  OR NEW.refund_total IS NOT OLD.refund_total
  OR NEW.tax_reversed IS NOT OLD.tax_reversed
)
BEGIN
  SELECT RAISE(ABORT, 'sales_returns: a submitted document is final; cancel it and raise a new one');
END;

-- What the links need to be looked up by (schemaLint: an index behind every foreign key).
CREATE INDEX idx_payment_methods_account ON payment_methods(account);
CREATE INDEX idx_bill_payments_method ON bill_payments(method);
CREATE INDEX idx_payment_entries_method ON payment_entries(method);
CREATE INDEX idx_sales_returns_refund_method ON sales_returns(refund_method);
