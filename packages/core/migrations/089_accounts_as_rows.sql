-- The accounts the books post to, as rows (foundation release, f9).
--
-- Until now an account was a key in code (`domain/ledger.ts`, ACCOUNTS) and
-- `gl_entries.account` held that key. A shop could not have a bank account of
-- its own, an expense head, other income or a fixed asset, because there was
-- nowhere to name one. This is that place.
--
-- The 23 accounts the books already use are written here as rows, with the
-- key as the id, so `gl_entries.account` already names a row and nothing that
-- posts changes. They are written alike on every till -- same ids, same names,
-- same fixed timestamps -- so the copies that meet in sync are the same row.
-- `built_in` marks them: the books depend on each, so none is switched off.
--
-- A kind is one of the five every set of books has. That list is a fact of
-- double entry, not a choice of this product, so it is a CHECK and not a
-- table: no release will need to add a sixth.
--
-- Additive. A till below 089 has no `accounts` in its replicated list and
-- skips these records (`ignoredTables`), and posts as it always did.

CREATE TABLE accounts (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  kind        TEXT NOT NULL CHECK (kind IN ('asset', 'liability', 'equity', 'income', 'expense')),
  built_in    INTEGER NOT NULL DEFAULT 0 CHECK (built_in IN (0, 1)),
  is_active   INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL,
  rev         INTEGER NOT NULL DEFAULT 1,
  origin_id   TEXT
) STRICT;

INSERT INTO accounts (id, name, kind, built_in, created_at, updated_at) VALUES
  ('cash', 'Cash taken at the counter', 'asset', 1, '2026-12-08T00:00:00.000Z', '2026-12-08T00:00:00.000Z'),
  ('upi', 'UPI and bank transfers', 'asset', 1, '2026-12-08T00:00:00.000Z', '2026-12-08T00:00:00.000Z'),
  ('card', 'Card receipts', 'asset', 1, '2026-12-08T00:00:00.000Z', '2026-12-08T00:00:00.000Z'),
  ('debtors', 'Customers (khata)', 'asset', 1, '2026-12-08T00:00:00.000Z', '2026-12-08T00:00:00.000Z'),
  ('stock', 'Stock in hand', 'asset', 1, '2026-12-08T00:00:00.000Z', '2026-12-08T00:00:00.000Z'),
  ('input_cgst', 'Input CGST', 'asset', 1, '2026-12-08T00:00:00.000Z', '2026-12-08T00:00:00.000Z'),
  ('input_sgst', 'Input SGST', 'asset', 1, '2026-12-08T00:00:00.000Z', '2026-12-08T00:00:00.000Z'),
  ('input_igst', 'Input IGST', 'asset', 1, '2026-12-08T00:00:00.000Z', '2026-12-08T00:00:00.000Z'),
  ('input_cess', 'Input cess', 'asset', 1, '2026-12-08T00:00:00.000Z', '2026-12-08T00:00:00.000Z'),
  ('creditors', 'Suppliers', 'liability', 1, '2026-12-08T00:00:00.000Z', '2026-12-08T00:00:00.000Z'),
  ('output_cgst', 'Output CGST', 'liability', 1, '2026-12-08T00:00:00.000Z', '2026-12-08T00:00:00.000Z'),
  ('output_sgst', 'Output SGST', 'liability', 1, '2026-12-08T00:00:00.000Z', '2026-12-08T00:00:00.000Z'),
  ('output_igst', 'Output IGST', 'liability', 1, '2026-12-08T00:00:00.000Z', '2026-12-08T00:00:00.000Z'),
  ('output_cess', 'Output cess', 'liability', 1, '2026-12-08T00:00:00.000Z', '2026-12-08T00:00:00.000Z'),
  ('opening_balance', 'Opening balances', 'equity', 1, '2026-12-08T00:00:00.000Z', '2026-12-08T00:00:00.000Z'),
  ('sales', 'Sales', 'income', 1, '2026-12-08T00:00:00.000Z', '2026-12-08T00:00:00.000Z'),
  ('round_off', 'Round off', 'income', 1, '2026-12-08T00:00:00.000Z', '2026-12-08T00:00:00.000Z'),
  ('cogs', 'Cost of goods sold', 'expense', 1, '2026-12-08T00:00:00.000Z', '2026-12-08T00:00:00.000Z'),
  ('stock_adjustment', 'Stock adjustments and wastage', 'expense', 1, '2026-12-08T00:00:00.000Z', '2026-12-08T00:00:00.000Z'),
  ('write_off', 'Debts written off', 'expense', 1, '2026-12-08T00:00:00.000Z', '2026-12-08T00:00:00.000Z'),
  ('expenses', 'Paid out of the drawer', 'expense', 1, '2026-12-08T00:00:00.000Z', '2026-12-08T00:00:00.000Z'),
  ('loyalty', 'Loyalty points redeemed', 'expense', 1, '2026-12-08T00:00:00.000Z', '2026-12-08T00:00:00.000Z'),
  ('cash_over_short', 'Drawer over and short', 'expense', 1, '2026-12-08T00:00:00.000Z', '2026-12-08T00:00:00.000Z');

CREATE TRIGGER bump_rev_accounts AFTER UPDATE ON accounts FOR EACH ROW
WHEN NEW.rev = OLD.rev AND (SELECT applying FROM sync_state WHERE id = 1) = 0
BEGIN
  UPDATE accounts SET rev = OLD.rev + 1 WHERE rowid = NEW.rowid;
END;

CREATE TRIGGER feed_accounts_ins AFTER INSERT ON accounts FOR EACH ROW
WHEN (SELECT applying FROM sync_state WHERE id = 1) = 0
BEGIN
  DELETE FROM change_feed WHERE table_name = 'accounts' AND row_id = NEW.id;
  INSERT INTO change_feed (table_name, row_id, op, at)
  VALUES ('accounts', NEW.id, 'upsert', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
END;

CREATE TRIGGER feed_accounts_upd AFTER UPDATE ON accounts FOR EACH ROW
WHEN (SELECT applying FROM sync_state WHERE id = 1) = 0
BEGIN
  DELETE FROM change_feed WHERE table_name = 'accounts' AND row_id = NEW.id;
  INSERT INTO change_feed (table_name, row_id, op, at)
  VALUES ('accounts', NEW.id, 'upsert', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
END;

CREATE TRIGGER feed_accounts_del AFTER DELETE ON accounts FOR EACH ROW
WHEN (SELECT applying FROM sync_state WHERE id = 1) = 0
BEGIN
  DELETE FROM change_feed WHERE table_name = 'accounts' AND row_id = OLD.id;
  INSERT INTO change_feed (table_name, row_id, op, at, deleted_rev)
  VALUES ('accounts', OLD.id, 'delete', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), OLD.rev);
END;
