# The foundation release (roadmap Phase 3)

Written 8 Dec 2026, for the owner to say yes or no to before any of it is
built. It is the one planned change to the database that tills on either side
of cannot sync across. After it, the things that used to need such a change
(a new way to pay, a new kind of document) are ordinary updates.

The findings it answers are the schema review of 3 Dec (the schema map
artifact): f1, f2, f5, f8 to f11 and f13. f12 (bill and order lines declared
twice) was answered in Phase 2 without a migration.

## What a breaking change means for a shop

Each till checks the other's database version in every hello. If one side has
a change the other cannot read, they refuse to sync (`SCHEMA_MISMATCH`) and
each says so on screen. Nothing is lost and nobody stops billing: every till
keeps billing offline, with its own bills held until it can sync. Once both
sides are on the new version they sync up and catch up exactly, which the
boundary tests measured (a year of a busy shop catches up in about a minute).

The main till goes first, because the main is where the other tills sync. Then
the other tills update one by one, each syncing as soon as it is on the new
version. So the only cost is a gap, usually minutes, where a second till's
bills wait to reach the main.

## Two kinds of change, two kinds of release

Most of Phase 3 is additive: new tables and new columns that an older till
ignores and a newer till fills in. Those can go out in ordinary releases,
mixed with anything else, with no gap at all.

Three items rebuild a table, because SQLite cannot change a CHECK constraint
or add a foreign key in place. Those three go in one breaking release, alone,
so a shop takes the gap once.

**Recommendation: the additive pieces first, one or two ordinary releases;
then the breaking release with only the three rebuilds in it.** It keeps the
breaking release small enough to check by hand, and every piece of the
additive work has been running in real shops before the rebuild touches them.

## The additive pieces (ordinary releases)

Each is a new migration classified `additive` in `migrationKinds.ts`.

1. **Accounts** (f9). An `accounts` table: the ledger keys used today (cash in
   hand, bank, debtors, creditors, sales, tax payable, stock, round off and so
   on) as rows, plus room for a shop's own: bank accounts, expense heads,
   other income, fixed assets. Nothing posts differently; `gl_entries.account`
   keeps its values, and a check makes every value used have a row.
2. **Locations** (f10). A `locations` table with one row, Shop, and a
   `location_id` on `stock_ledger`, `batch_movements` and the stock cache,
   filled with Shop for every existing row. Godowns and branches can then be
   added later without touching these tables again. Nothing on screen
   changes.
3. **Custom fields** (f11). A `custom_fields` table (which record it is on,
   name, kind: text, number, date, yes/no, a list) and an `extra` column of
   JSON on items, customers, suppliers and bills. Laid down only; the screens
   come with the feature.
4. **Official unit codes** (f13). A `uqc` column on items' units, filled by a
   best guess from today's unit names (pcs to PCS, kg to KGS, box to BOX), with
   anything not guessed left blank and listed on the Problems page. For the
   HSN summary in GSTR-1.
5. **Due dates and free quantity.** `bills.due_date` (empty: no due date), and
   `free_qty` on `bill_items`, `document_items` and `stock_entry_items` (0 for
   every existing line). Laid down only, so those two features are screens and
   nothing else. One change to the shared line columns from Phase 2 covers
   bills and orders together.
6. **One home for barcodes, photos and sign-in facts** (f5). Found already
   done when it came to be built (8 Dec): barcodes are written to
   `product_barcodes`, which the scanner reads, and `products.barcode` is kept
   as a copy of the primary; nothing writes `products.image_path`; and sign-in
   counts go to each till's `user_sessions` row, with the `users` columns
   written only for a till that cannot say which machine it is (049, held by
   `aSignInIsNotShopNews.test.ts`). The lists, the export and the import still
   read `products.barcode` as the primary; a later release reads
   `product_barcodes` there and a later one again drops the column. The MRP
   rule is already one function, `lineMrp` (`repos/pricing.ts`): the box's own
   MRP when the shop uses box prices, else the batch's, else the item's, times
   what the unit holds.

## The breaking release (three rebuilds, nothing else)

Classified `breaking`; `MIN_PEER_SCHEMA_VERSION` rises to it.

1. **Payment methods as rows** (f8). A `payment_methods` table: cash, UPI,
   card, credit, loyalty and adjustment as rows, each naming the ledger
   account it posts to. The CHECK lists on `bill_payments.method`,
   `payment_entries.method` and `sales_returns.refund_method` become a link to
   that table. After this, a new way to pay (cheque, NEFT, a wallet) is a row,
   and an older till that receives a bill paid by cheque already knows where
   it goes in the books, because the row came with the bill.
2. **Open document kinds** (f8). The CHECK lists on `documents.kind`,
   `stock_entries.entry_type` and `bills.kind` become links to a kinds table.
   After this, supplier returns, debit notes and delivery challans are new
   rows and new screens, not a table rebuild.
3. **Batch links that cannot go wrong** (f1, f2). `stock_entry_batches.item_id`
   gets the foreign key it lacks, and a batch named on a bill line, a stock
   movement or a purchase line has to belong to that line's item. Today
   nothing stops either, and a purchase edited at the wrong moment can leave
   expiry tracking pointing at nothing.

These three rebuild `bill_payments`, `payment_entries`, `sales_returns`,
`documents`, `stock_entries`, `bills` and `stock_entry_batches`. Several have
append-only triggers (submitted bills are final), and each is recreated
exactly as it is, which a test compares against the current schema.

### Built, 9 Dec 2026, on the branch `foundation-break`

Held on its own branch so nothing tagged from `phase-2-foundations` carries
it. Merged only when the owner says so.

- **The runner first (21e0131).** Rebuilding a table other tables point at
  the way 078 rebuilt `document_fulfilments` deletes the old table's rows on
  the drop, and every `ON DELETE CASCADE` child with them: rebuilding `bills`
  would have emptied `bill_payments`. Shown on a throwaway database before a
  line of the release was written. A migration whose first line is
  `KEYS_OFF` (`db/migrate.ts`) now runs with foreign keys off for the
  connection, `legacy_alter_table` on, and `PRAGMA foreign_key_check` before
  it commits; one dangling link and nothing is kept. The till's one Rust
  connection makes this safe. **The libSQL driver (Phase 6) has not been
  checked for it and must be before a cloud till migrates through it.**
- **095, ways to pay (e15dafe).** `payment_methods`, each naming its account;
  cheque and bank transfer post to "UPI and bank transfers" (decided 9 Dec).
  The counter has Cheque and Bank transfer buttons; "Card/NEFT" is Card.
- **096, kinds (25a31d0).** `document_kinds`, `stock_entry_types`,
  `bill_kinds`.
- **097, batch links (a207c32).** The link on `stock_entry_batches.item_id`,
  stray rows cleared first, and a same-item guard on purchase batch rows,
  bill lines and batch movements.

Each rebuilt CREATE is generated from the migrated schema with only the
CHECK swapped, and every index and trigger comes back word for word. Over the
real-shop fixture the upgrade loses nothing and the GST export is unchanged.

Still to do before any shop: preflight on a copy of each shop's database,
the release pair test for a breaking pair, and the four local tills updated
main first.

## How it is checked before any shop takes it

- **Preflight on a copy of each shop's database** (`support.ts preflight`,
  built this week): applies the release to the copy and compares the books,
  stock and totals before and after. Database and books must match exactly,
  or that shop does not get the release. The copies come from the backups the
  tills already mail.
- **The release pair test** (`release.yml`): the new version syncing with the
  last released one, both ways, for the additive releases; and for the
  breaking one, that the two refuse each other cleanly and catch up after.
- **The four local tills** updated in the real order (main first) with bills
  being made on the others during the gap.

## Rollout

1. Additive releases go out as usual.
2. The breaking release goes out held back: no shop gets it until it is
   released to that shop by name (`release.ts target --only`).
3. For each shop: preflight green, then main till first, then the others.
   A shop whose preflight is not green stays on the version before, and the
   console says why.
4. A shop that is offline for weeks updates when it is next online, main
   first. The main refuses newer tills until it has updated
   (`MAIN_BEHIND`), so a shop cannot end up with its tills split the other
   way round.

## Decided, 8 Dec 2026

1. Additive pieces first, in ordinary releases; then a breaking release with
   only the three rebuilds.
2. Cheque and bank transfer (NEFT) are added as payment methods in the
   breaking release itself.
3. Custom fields on items, customers, suppliers and bills.
4. Whether the breaking release goes to one shop first and waits: to be
   decided when it is ready.

## The questions as they were asked

1. Additive pieces first, then a small breaking release (recommended), or
   everything in one release?
2. Should cheque and bank transfer (NEFT) be added as payment methods in the
   breaking release itself, or later as rows once it is out?
3. Custom fields: on items, customers, suppliers and bills, or a shorter list?
4. Should the breaking release go to one shop first (the one with two tills
   that you know best) and wait a week before any other?
