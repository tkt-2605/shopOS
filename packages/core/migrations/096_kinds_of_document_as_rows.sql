-- shopos: rebuilds a parent table
--
-- Kinds of document as rows (foundation release, f8).
--
-- What a document is -- a quotation, a sales order, a purchase order; a
-- purchase, an adjustment, opening stock or wastage; a sale or an opening
-- balance -- was a CHECK list on `documents.kind`, `stock_entries.entry_type`
-- and `bills.kind`. Each is a small table now and the column links to it, so
-- a supplier return, a debit note or a delivery challan is a row and a screen,
-- not another table rebuild.
--
-- Three tables rather than one, because a link names one table: a single list
-- of every kind would let a bill call itself a quotation. They travel like any
-- other record, so a till handed a document of a kind it has not seen gets
-- the kind with it.
--
-- Seeded before their triggers exist, with one fixed time, so every till
-- writes the same rows and none is fed as news (as 089 and 095 did).
--
-- `documents`, `stock_entries` and `bills` are rebuilt the keys-off way
-- (`db/migrate.ts`, KEYS_OFF): every line, payment, return, fulfilment and
-- stock movement points at one of them. Each CREATE is the table's own as it
-- stood, with only the CHECK swapped for the link, and every index and
-- trigger -- the submitted-is-final guards among them -- is put back word for
-- word.
--
-- Breaking: a till below this refuses a kind it does not list at the CHECK.

-- What a document is.
CREATE TABLE document_kinds (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  built_in    INTEGER NOT NULL DEFAULT 0 CHECK (built_in IN (0, 1)),
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL,
  rev         INTEGER NOT NULL DEFAULT 1,
  origin_id   TEXT
) STRICT;

INSERT INTO document_kinds (id, name, built_in, created_at, updated_at) VALUES
  ('quotation', 'Quotation', 1, '2026-12-09T00:00:00.000Z', '2026-12-09T00:00:00.000Z'),
  ('sales_order', 'Sales order', 1, '2026-12-09T00:00:00.000Z', '2026-12-09T00:00:00.000Z'),
  ('purchase_order', 'Purchase order', 1, '2026-12-09T00:00:00.000Z', '2026-12-09T00:00:00.000Z');

CREATE TRIGGER bump_rev_document_kinds AFTER UPDATE ON document_kinds FOR EACH ROW
WHEN NEW.rev = OLD.rev AND (SELECT applying FROM sync_state WHERE id = 1) = 0
BEGIN
  UPDATE document_kinds SET rev = OLD.rev + 1 WHERE rowid = NEW.rowid;
END;

CREATE TRIGGER feed_document_kinds_ins AFTER INSERT ON document_kinds FOR EACH ROW
WHEN (SELECT applying FROM sync_state WHERE id = 1) = 0
BEGIN
  DELETE FROM change_feed WHERE table_name = 'document_kinds' AND row_id = NEW.id;
  INSERT INTO change_feed (table_name, row_id, op, at)
  VALUES ('document_kinds', NEW.id, 'upsert', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
END;

CREATE TRIGGER feed_document_kinds_upd AFTER UPDATE ON document_kinds FOR EACH ROW
WHEN (SELECT applying FROM sync_state WHERE id = 1) = 0
BEGIN
  DELETE FROM change_feed WHERE table_name = 'document_kinds' AND row_id = NEW.id;
  INSERT INTO change_feed (table_name, row_id, op, at)
  VALUES ('document_kinds', NEW.id, 'upsert', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
END;

CREATE TRIGGER feed_document_kinds_del AFTER DELETE ON document_kinds FOR EACH ROW
WHEN (SELECT applying FROM sync_state WHERE id = 1) = 0
BEGIN
  DELETE FROM change_feed WHERE table_name = 'document_kinds' AND row_id = OLD.id;
  INSERT INTO change_feed (table_name, row_id, op, at, deleted_rev)
  VALUES ('document_kinds', OLD.id, 'delete', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), OLD.rev);
END;

-- What a stock entry is.
CREATE TABLE stock_entry_types (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  built_in    INTEGER NOT NULL DEFAULT 0 CHECK (built_in IN (0, 1)),
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL,
  rev         INTEGER NOT NULL DEFAULT 1,
  origin_id   TEXT
) STRICT;

INSERT INTO stock_entry_types (id, name, built_in, created_at, updated_at) VALUES
  ('purchase', 'Purchase', 1, '2026-12-09T00:00:00.000Z', '2026-12-09T00:00:00.000Z'),
  ('adjustment', 'Adjustment', 1, '2026-12-09T00:00:00.000Z', '2026-12-09T00:00:00.000Z'),
  ('opening', 'Opening stock', 1, '2026-12-09T00:00:00.000Z', '2026-12-09T00:00:00.000Z'),
  ('wastage', 'Wastage', 1, '2026-12-09T00:00:00.000Z', '2026-12-09T00:00:00.000Z');

CREATE TRIGGER bump_rev_stock_entry_types AFTER UPDATE ON stock_entry_types FOR EACH ROW
WHEN NEW.rev = OLD.rev AND (SELECT applying FROM sync_state WHERE id = 1) = 0
BEGIN
  UPDATE stock_entry_types SET rev = OLD.rev + 1 WHERE rowid = NEW.rowid;
END;

CREATE TRIGGER feed_stock_entry_types_ins AFTER INSERT ON stock_entry_types FOR EACH ROW
WHEN (SELECT applying FROM sync_state WHERE id = 1) = 0
BEGIN
  DELETE FROM change_feed WHERE table_name = 'stock_entry_types' AND row_id = NEW.id;
  INSERT INTO change_feed (table_name, row_id, op, at)
  VALUES ('stock_entry_types', NEW.id, 'upsert', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
END;

CREATE TRIGGER feed_stock_entry_types_upd AFTER UPDATE ON stock_entry_types FOR EACH ROW
WHEN (SELECT applying FROM sync_state WHERE id = 1) = 0
BEGIN
  DELETE FROM change_feed WHERE table_name = 'stock_entry_types' AND row_id = NEW.id;
  INSERT INTO change_feed (table_name, row_id, op, at)
  VALUES ('stock_entry_types', NEW.id, 'upsert', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
END;

CREATE TRIGGER feed_stock_entry_types_del AFTER DELETE ON stock_entry_types FOR EACH ROW
WHEN (SELECT applying FROM sync_state WHERE id = 1) = 0
BEGIN
  DELETE FROM change_feed WHERE table_name = 'stock_entry_types' AND row_id = OLD.id;
  INSERT INTO change_feed (table_name, row_id, op, at, deleted_rev)
  VALUES ('stock_entry_types', OLD.id, 'delete', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), OLD.rev);
END;

-- What a bill is: a sale, or the opening balance a payment allocates against (013).
CREATE TABLE bill_kinds (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  built_in    INTEGER NOT NULL DEFAULT 0 CHECK (built_in IN (0, 1)),
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL,
  rev         INTEGER NOT NULL DEFAULT 1,
  origin_id   TEXT
) STRICT;

INSERT INTO bill_kinds (id, name, built_in, created_at, updated_at) VALUES
  ('sale', 'Sale', 1, '2026-12-09T00:00:00.000Z', '2026-12-09T00:00:00.000Z'),
  ('opening', 'Opening balance', 1, '2026-12-09T00:00:00.000Z', '2026-12-09T00:00:00.000Z');

CREATE TRIGGER bump_rev_bill_kinds AFTER UPDATE ON bill_kinds FOR EACH ROW
WHEN NEW.rev = OLD.rev AND (SELECT applying FROM sync_state WHERE id = 1) = 0
BEGIN
  UPDATE bill_kinds SET rev = OLD.rev + 1 WHERE rowid = NEW.rowid;
END;

CREATE TRIGGER feed_bill_kinds_ins AFTER INSERT ON bill_kinds FOR EACH ROW
WHEN (SELECT applying FROM sync_state WHERE id = 1) = 0
BEGIN
  DELETE FROM change_feed WHERE table_name = 'bill_kinds' AND row_id = NEW.id;
  INSERT INTO change_feed (table_name, row_id, op, at)
  VALUES ('bill_kinds', NEW.id, 'upsert', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
END;

CREATE TRIGGER feed_bill_kinds_upd AFTER UPDATE ON bill_kinds FOR EACH ROW
WHEN (SELECT applying FROM sync_state WHERE id = 1) = 0
BEGIN
  DELETE FROM change_feed WHERE table_name = 'bill_kinds' AND row_id = NEW.id;
  INSERT INTO change_feed (table_name, row_id, op, at)
  VALUES ('bill_kinds', NEW.id, 'upsert', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
END;

CREATE TRIGGER feed_bill_kinds_del AFTER DELETE ON bill_kinds FOR EACH ROW
WHEN (SELECT applying FROM sync_state WHERE id = 1) = 0
BEGIN
  DELETE FROM change_feed WHERE table_name = 'bill_kinds' AND row_id = OLD.id;
  INSERT INTO change_feed (table_name, row_id, op, at, deleted_rev)
  VALUES ('bill_kinds', OLD.id, 'delete', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), OLD.rev);
END;

-- documents
CREATE TABLE documents_new (
  id              TEXT PRIMARY KEY,
  doc_no          TEXT NOT NULL UNIQUE,
  kind            TEXT NOT NULL REFERENCES document_kinds(id),
  docstatus       INTEGER NOT NULL DEFAULT 0 CHECK (docstatus IN (0, 1, 2)),
  register_id     TEXT NOT NULL REFERENCES registers(id),

  -- A sales document names a customer; a purchase order names a supplier. One
  -- of the two, never both, which the CHECK at the end of the table enforces.
  customer_id     TEXT REFERENCES customers(id),
  customer_name   TEXT,
  supplier_id     TEXT REFERENCES suppliers(id),
  supplier_name   TEXT,

  posting_date    TEXT NOT NULL,
  -- A quotation that never expires is a price the shop is held to for ever.
  valid_until     TEXT,

  subtotal        INTEGER NOT NULL DEFAULT 0,
  discount        INTEGER NOT NULL DEFAULT 0 CHECK (discount >= 0),
  taxable_total   INTEGER NOT NULL DEFAULT 0,
  tax_total       INTEGER NOT NULL DEFAULT 0,
  round_off       INTEGER NOT NULL DEFAULT 0,
  grand_total     INTEGER NOT NULL DEFAULT 0,

  place_of_supply TEXT,
  notes           TEXT,
  terms           TEXT,

  -- What this came from, when it was made by converting something else. The
  -- chain a quotation walks is quotation -> sales order -> bill.
  converted_from  TEXT REFERENCES documents(id),

  created_by      TEXT NOT NULL REFERENCES users(id),
  cancelled_by    TEXT REFERENCES users(id),
  cancelled_at    TEXT,
  cancel_reason   TEXT,
  rev             INTEGER NOT NULL DEFAULT 1,
  origin_id       TEXT,
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL, amended_from TEXT REFERENCES documents(id),

  CHECK (
    (kind = 'purchase_order' AND supplier_id IS NOT NULL AND customer_id IS NULL)
    OR (kind <> 'purchase_order' AND supplier_id IS NULL)
  )
) STRICT;
INSERT INTO documents_new SELECT * FROM documents;
DROP TABLE documents;
ALTER TABLE documents_new RENAME TO documents;

CREATE INDEX idx_documents_amended_from ON documents(amended_from);
CREATE INDEX idx_documents_cancelled_by ON documents(cancelled_by);
CREATE INDEX idx_documents_converted ON documents(converted_from);
CREATE INDEX idx_documents_created_by ON documents(created_by);
CREATE INDEX idx_documents_customer ON documents(customer_id);
CREATE INDEX idx_documents_kind_date ON documents(kind, posting_date);
CREATE INDEX idx_documents_register ON documents(register_id);
CREATE INDEX idx_documents_supplier ON documents(supplier_id);

CREATE TRIGGER bump_rev_documents AFTER UPDATE ON documents FOR EACH ROW
WHEN NEW.rev = OLD.rev AND (SELECT applying FROM sync_state WHERE id = 1) = 0
BEGIN
  UPDATE documents SET rev = OLD.rev + 1 WHERE rowid = NEW.rowid;
END;

CREATE TRIGGER check_documents_ins BEFORE INSERT ON documents FOR EACH ROW
WHEN NEW.posting_date NOT GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]-[0-3][0-9]'
BEGIN SELECT RAISE(ABORT, 'documents: posting_date is YYYY-MM-DD'); END;

CREATE TRIGGER check_documents_upd BEFORE UPDATE ON documents FOR EACH ROW
WHEN NEW.posting_date NOT GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]-[0-3][0-9]'
BEGIN SELECT RAISE(ABORT, 'documents: posting_date is YYYY-MM-DD'); END;

CREATE TRIGGER documents_submitted_is_final BEFORE UPDATE ON documents FOR EACH ROW
WHEN OLD.docstatus > 0 AND (
  NEW.docstatus < OLD.docstatus
  OR NEW.doc_no IS NOT OLD.doc_no
  OR NEW.posting_date IS NOT OLD.posting_date
  OR NEW.created_by IS NOT OLD.created_by
  OR NEW.register_id IS NOT OLD.register_id
  OR NEW.customer_id IS NOT OLD.customer_id
  OR NEW.subtotal IS NOT OLD.subtotal
  OR NEW.discount IS NOT OLD.discount
  OR NEW.taxable_total IS NOT OLD.taxable_total
  OR NEW.tax_total IS NOT OLD.tax_total
  OR NEW.round_off IS NOT OLD.round_off
  OR NEW.grand_total IS NOT OLD.grand_total
  OR NEW.place_of_supply IS NOT OLD.place_of_supply
  OR NEW.amended_from IS NOT OLD.amended_from
)
BEGIN
  SELECT RAISE(ABORT, 'documents: a submitted document is final; cancel it and raise a new one');
END;

CREATE TRIGGER feed_documents_del AFTER DELETE ON documents FOR EACH ROW
WHEN (SELECT applying FROM sync_state WHERE id = 1) = 0
BEGIN
  DELETE FROM change_feed WHERE table_name = 'documents' AND row_id = OLD.id;
  INSERT INTO change_feed (table_name, row_id, op, at, deleted_rev)
  VALUES ('documents', OLD.id, 'delete', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), OLD.rev);
END;

CREATE TRIGGER feed_documents_ins AFTER INSERT ON documents FOR EACH ROW
WHEN (SELECT applying FROM sync_state WHERE id = 1) = 0
BEGIN
  DELETE FROM change_feed WHERE table_name = 'documents' AND row_id = NEW.id;
  INSERT INTO change_feed (table_name, row_id, op, at)
  VALUES ('documents', NEW.id, 'upsert', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
END;

CREATE TRIGGER feed_documents_upd AFTER UPDATE ON documents FOR EACH ROW
WHEN (SELECT applying FROM sync_state WHERE id = 1) = 0
BEGIN
  DELETE FROM change_feed WHERE table_name = 'documents' AND row_id = NEW.id;
  INSERT INTO change_feed (table_name, row_id, op, at)
  VALUES ('documents', NEW.id, 'upsert', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
END;

-- stock_entries
CREATE TABLE stock_entries_new (
  id            TEXT PRIMARY KEY,
  doc_no        TEXT NOT NULL UNIQUE,
  docstatus     INTEGER NOT NULL DEFAULT 0 CHECK (docstatus IN (0, 1, 2)),
  amended_from  TEXT REFERENCES stock_entries(id),
  entry_type    TEXT NOT NULL REFERENCES stock_entry_types(id),
  posting_date  TEXT NOT NULL,
  supplier_id   TEXT REFERENCES suppliers(id),
  supplier_name TEXT,
  reference     TEXT,
  notes         TEXT,
  created_by    TEXT NOT NULL REFERENCES users(id),
  rev           INTEGER NOT NULL DEFAULT 1,
  origin_id     TEXT,
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
, supplier_invoice_no TEXT
  CHECK (supplier_invoice_no IS NULL OR length(supplier_invoice_no) BETWEEN 1 AND 40), supplier_invoice_date TEXT
  CHECK (supplier_invoice_date IS NULL
    OR supplier_invoice_date GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]-[0-3][0-9]'), round_off INTEGER NOT NULL DEFAULT 0, invoice_total INTEGER NOT NULL DEFAULT 0, input_tax_claimed INTEGER NOT NULL DEFAULT 1
  CHECK (input_tax_claimed IN (0, 1))) STRICT;
INSERT INTO stock_entries_new SELECT * FROM stock_entries;
DROP TABLE stock_entries;
ALTER TABLE stock_entries_new RENAME TO stock_entries;

CREATE INDEX idx_stock_entries_amended_from ON stock_entries(amended_from);
CREATE INDEX idx_stock_entries_created_by ON stock_entries(created_by);
CREATE INDEX idx_stock_entries_date            ON stock_entries(posting_date);
CREATE INDEX idx_stock_entries_supplier ON stock_entries(supplier_id, docstatus, posting_date);

CREATE TRIGGER bump_rev_stock_entries AFTER UPDATE ON stock_entries FOR EACH ROW
WHEN NEW.rev = OLD.rev AND (SELECT applying FROM sync_state WHERE id = 1) = 0
BEGIN
  UPDATE stock_entries SET rev = OLD.rev + 1 WHERE rowid = NEW.rowid;
END;

CREATE TRIGGER check_stock_entries_ins BEFORE INSERT ON stock_entries FOR EACH ROW
WHEN NEW.posting_date NOT GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]-[0-3][0-9]'
BEGIN SELECT RAISE(ABORT, 'stock_entries: posting_date is YYYY-MM-DD'); END;

CREATE TRIGGER check_stock_entries_upd BEFORE UPDATE ON stock_entries FOR EACH ROW
WHEN NEW.posting_date NOT GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]-[0-3][0-9]'
BEGIN SELECT RAISE(ABORT, 'stock_entries: posting_date is YYYY-MM-DD'); END;

CREATE TRIGGER feed_stock_entries_del AFTER DELETE ON stock_entries FOR EACH ROW
WHEN (SELECT applying FROM sync_state WHERE id = 1) = 0
BEGIN
  DELETE FROM change_feed WHERE table_name = 'stock_entries' AND row_id = OLD.id;
  INSERT INTO change_feed (table_name, row_id, op, at, deleted_rev)
  VALUES ('stock_entries', OLD.id, 'delete', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), OLD.rev);
END;

CREATE TRIGGER feed_stock_entries_ins AFTER INSERT ON stock_entries FOR EACH ROW
WHEN (SELECT applying FROM sync_state WHERE id = 1) = 0
BEGIN
  DELETE FROM change_feed WHERE table_name = 'stock_entries' AND row_id = NEW.id;
  INSERT INTO change_feed (table_name, row_id, op, at)
  VALUES ('stock_entries', NEW.id, 'upsert', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
END;

CREATE TRIGGER feed_stock_entries_upd AFTER UPDATE ON stock_entries FOR EACH ROW
WHEN (SELECT applying FROM sync_state WHERE id = 1) = 0
BEGIN
  DELETE FROM change_feed WHERE table_name = 'stock_entries' AND row_id = NEW.id;
  INSERT INTO change_feed (table_name, row_id, op, at)
  VALUES ('stock_entries', NEW.id, 'upsert', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
END;

CREATE TRIGGER stock_entries_submitted_is_final BEFORE UPDATE ON stock_entries FOR EACH ROW
WHEN OLD.docstatus > 0 AND (
  NEW.docstatus < OLD.docstatus
  OR NEW.doc_no IS NOT OLD.doc_no
  OR NEW.posting_date IS NOT OLD.posting_date
  OR NEW.created_by IS NOT OLD.created_by
  OR NEW.amended_from IS NOT OLD.amended_from
  OR NEW.round_off IS NOT OLD.round_off
  OR NEW.invoice_total IS NOT OLD.invoice_total
  OR NEW.supplier_invoice_no IS NOT OLD.supplier_invoice_no
  OR NEW.supplier_invoice_date IS NOT OLD.supplier_invoice_date
  OR NEW.input_tax_claimed IS NOT OLD.input_tax_claimed
)
BEGIN
  SELECT RAISE(ABORT, 'stock_entries: a submitted document is final; cancel it and raise a new one');
END;

-- bills
CREATE TABLE bills_new (
  id             TEXT PRIMARY KEY,
  doc_no         TEXT NOT NULL UNIQUE,
  docstatus      INTEGER NOT NULL DEFAULT 0 CHECK (docstatus IN (0, 1, 2)),
  amended_from   TEXT REFERENCES bills(id),
  register_id    TEXT NOT NULL REFERENCES registers(id),
  session_id     TEXT REFERENCES cash_sessions(id),
  customer_id    TEXT REFERENCES customers(id),
  customer_name  TEXT,
  posting_date   TEXT NOT NULL,
  subtotal       INTEGER NOT NULL DEFAULT 0,
  discount       INTEGER NOT NULL DEFAULT 0 CHECK (discount >= 0),
  taxable_total  INTEGER NOT NULL DEFAULT 0,
  tax_total      INTEGER NOT NULL DEFAULT 0,
  round_off      INTEGER NOT NULL DEFAULT 0,
  grand_total    INTEGER NOT NULL DEFAULT 0,
  paid_total     INTEGER NOT NULL DEFAULT 0,
  credit_total   INTEGER NOT NULL DEFAULT 0 CHECK (credit_total >= 0),
  place_of_supply TEXT,
  idempotency_key TEXT UNIQUE,
  notes          TEXT,
  created_by     TEXT NOT NULL REFERENCES users(id),
  cancelled_by   TEXT REFERENCES users(id),
  cancelled_at   TEXT,
  cancel_reason  TEXT,
  rev            INTEGER NOT NULL DEFAULT 1,
  origin_id      TEXT,
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL
, kind TEXT NOT NULL DEFAULT 'sale'
  REFERENCES bill_kinds(id), converted_from TEXT REFERENCES documents(id), supply_type TEXT
  CHECK (supply_type IN ('intra_state', 'inter_state')), customer_gstin TEXT, customer_address TEXT, customer_state_code TEXT, reverse_charge INTEGER NOT NULL DEFAULT 0
  CHECK (reverse_charge IN (0, 1)), extra TEXT, due_date TEXT) STRICT;
INSERT INTO bills_new SELECT * FROM bills;
DROP TABLE bills;
ALTER TABLE bills_new RENAME TO bills;

CREATE INDEX idx_bills_amended_from ON bills(amended_from);
CREATE INDEX idx_bills_cancelled_by ON bills(cancelled_by);
CREATE INDEX idx_bills_converted ON bills(converted_from);
CREATE INDEX idx_bills_created_by ON bills(created_by);
CREATE INDEX idx_bills_customer ON bills(customer_id);
CREATE INDEX idx_bills_date     ON bills(posting_date);
CREATE INDEX idx_bills_kind ON bills(kind) WHERE kind <> 'sale';
CREATE INDEX idx_bills_ledger ON bills(kind, docstatus, posting_date);
CREATE INDEX idx_bills_register_status_date ON bills(register_id, docstatus, posting_date);
CREATE INDEX idx_bills_session ON bills(session_id);
CREATE INDEX idx_bills_status   ON bills(docstatus);

CREATE TRIGGER bills_submitted_is_final BEFORE UPDATE ON bills FOR EACH ROW
WHEN OLD.docstatus > 0 AND (
  NEW.docstatus < OLD.docstatus
  OR NEW.doc_no IS NOT OLD.doc_no
  OR NEW.posting_date IS NOT OLD.posting_date
  OR NEW.created_by IS NOT OLD.created_by
  OR NEW.amended_from IS NOT OLD.amended_from
  OR NEW.register_id IS NOT OLD.register_id
  OR NEW.session_id IS NOT OLD.session_id
  OR NEW.customer_id IS NOT OLD.customer_id
  OR NEW.idempotency_key IS NOT OLD.idempotency_key
  OR NEW.subtotal IS NOT OLD.subtotal
  OR NEW.discount IS NOT OLD.discount
  OR NEW.taxable_total IS NOT OLD.taxable_total
  OR NEW.tax_total IS NOT OLD.tax_total
  OR NEW.round_off IS NOT OLD.round_off
  OR NEW.grand_total IS NOT OLD.grand_total
  OR NEW.credit_total IS NOT OLD.credit_total
  OR NEW.place_of_supply IS NOT OLD.place_of_supply
  OR NEW.supply_type IS NOT OLD.supply_type
  OR NEW.customer_gstin IS NOT OLD.customer_gstin
  OR NEW.customer_state_code IS NOT OLD.customer_state_code
  OR NEW.customer_address IS NOT OLD.customer_address
)
BEGIN
  SELECT RAISE(ABORT, 'bills: a submitted document is final; cancel it and raise a new one');
END;

CREATE TRIGGER bump_rev_bills AFTER UPDATE ON bills FOR EACH ROW
WHEN NEW.rev = OLD.rev AND (SELECT applying FROM sync_state WHERE id = 1) = 0
BEGIN
  UPDATE bills SET rev = OLD.rev + 1 WHERE rowid = NEW.rowid;
END;

CREATE TRIGGER check_bills_ins BEFORE INSERT ON bills FOR EACH ROW
WHEN NEW.reverse_charge NOT IN (0, 1)
  OR NEW.subtotal < 0 OR NEW.tax_total < 0 OR NEW.grand_total < 0 OR NEW.paid_total < 0
  OR NEW.posting_date NOT GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]-[0-3][0-9]'
BEGIN SELECT RAISE(ABORT, 'bills: totals are not negative and posting_date is YYYY-MM-DD'); END;

CREATE TRIGGER check_bills_upd BEFORE UPDATE ON bills FOR EACH ROW
WHEN NEW.reverse_charge NOT IN (0, 1)
  OR NEW.subtotal < 0 OR NEW.tax_total < 0 OR NEW.grand_total < 0 OR NEW.paid_total < 0
  OR NEW.posting_date NOT GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]-[0-3][0-9]'
BEGIN SELECT RAISE(ABORT, 'bills: totals are not negative and posting_date is YYYY-MM-DD'); END;

CREATE TRIGGER feed_bills_del AFTER DELETE ON bills FOR EACH ROW
WHEN (SELECT applying FROM sync_state WHERE id = 1) = 0
 AND OLD.docstatus <> 0
BEGIN
  DELETE FROM change_feed WHERE table_name = 'bills' AND row_id = OLD.id;
  INSERT INTO change_feed (table_name, row_id, op, at, deleted_rev)
  VALUES ('bills', OLD.id, 'delete', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), OLD.rev);
END;

CREATE TRIGGER feed_bills_ins AFTER INSERT ON bills FOR EACH ROW
WHEN (SELECT applying FROM sync_state WHERE id = 1) = 0
 AND NEW.docstatus <> 0
BEGIN
  DELETE FROM change_feed WHERE table_name = 'bills' AND row_id = NEW.id;
  INSERT INTO change_feed (table_name, row_id, op, at)
  VALUES ('bills', NEW.id, 'upsert', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
END;

CREATE TRIGGER feed_bills_upd AFTER UPDATE ON bills FOR EACH ROW
WHEN (SELECT applying FROM sync_state WHERE id = 1) = 0
 AND NEW.docstatus <> 0
BEGIN
  DELETE FROM change_feed WHERE table_name = 'bills' AND row_id = NEW.id;
  INSERT INTO change_feed (table_name, row_id, op, at)
  VALUES ('bills', NEW.id, 'upsert', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
END;

-- What the new link is looked up by (an index behind every foreign key).
CREATE INDEX idx_stock_entries_entry_type ON stock_entries(entry_type);
