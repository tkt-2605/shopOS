-- A date a credit bill is due, and goods given free on a line (foundation
-- release). Laid now so both features are screens and nothing else.
--
-- `bills.due_date`: the day a bill on credit is to be paid. Empty is no due
-- date, which is what every bill has had.
--
-- `free_qty` on bill, order and purchase lines: "buy 10, get 1 free", given
-- to a customer or received from a supplier. Scaled x10^4 like every
-- quantity, and apart from `qty` because nothing is charged for it: the
-- rate, the tax and the totals stay on `qty`, and the free goods still leave
-- (or reach) the shelf. Zero on every line written before.
--
-- Additive. A till below 093 has no free goods to give, so the lines it
-- writes have none, which is what the default says (`REVIEWED_DEFAULTS`). A
-- line it cannot read the column of is never relayed back to a till that can:
-- the main updates first (`MAIN_BEHIND`), and a till only sends the main what
-- the main lacks.

ALTER TABLE bills ADD COLUMN due_date TEXT;
ALTER TABLE bill_items ADD COLUMN free_qty INTEGER NOT NULL DEFAULT 0 CHECK (free_qty >= 0);
ALTER TABLE document_items ADD COLUMN free_qty INTEGER NOT NULL DEFAULT 0 CHECK (free_qty >= 0);
ALTER TABLE stock_entry_items ADD COLUMN free_qty INTEGER NOT NULL DEFAULT 0 CHECK (free_qty >= 0);
