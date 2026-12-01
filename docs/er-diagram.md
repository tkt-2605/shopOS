# ER diagram and normalisation checks

Read off `docs/schema.md` (schema version 88, 57 tables). Foreign keys are the ones
declared in the migrations; `foreign_keys = ON` is set by the Node driver and sync apply
defers them inside its transaction. Mermaid renders on GitHub and in most editors.

Every table also carries `origin_id`, `rev`, `updated_at` for sync. They are left out of the
diagrams. Dotted lines are references with no declared foreign key.

## 1. Sales and documents

```mermaid
erDiagram
  customers ||--o{ bills : buys
  registers ||--o{ bills : rings
  cash_sessions ||--o{ bills : during
  users ||--o{ bills : created_by
  bills ||--|{ bill_items : has
  bills ||--o{ bill_payments : paid_by
  bills ||--o| bill_emails : emailed
  bills ||--o{ bills : amended_from
  products ||--o{ bill_items : sold_as
  batches ||--o{ bill_items : from_batch
  bills ||--o{ sales_returns : returned_by
  sales_returns ||--|{ sales_return_items : has
  bill_items ||--o{ sales_return_items : returns
  payment_entries ||--o| sales_returns : credit_note
  documents ||--|{ document_items : has
  documents ||--o{ documents : converted_from
  customers ||--o{ documents : for
  suppliers ||--o{ documents : from
  documents ||--o{ document_fulfilments : fulfilled_by
  document_items ||--o{ document_fulfilments : line
  bills ||--o{ bill_fulfilments : fulfils
  documents ||--o{ bill_fulfilments : against
  document_items ||--o{ bill_fulfilments : line
  documents ||--o{ bills : converted_from
```

## 2. Catalog and pricing

```mermaid
erDiagram
  categories ||--o{ categories : parent
  categories ||--o{ products : groups
  products ||--o{ products : parent_product
  products ||--o{ product_barcodes : has
  products ||--o{ product_units : sold_in
  products ||--o| product_photos : pictured
  attachments ||--o{ product_photos : photo_and_thumb
  products ||--o| product_stock : cached_qty
  products ||--o{ batches : lots
  batches ||--o{ batch_movements : moves
  products ||--o{ batch_movements : of
  price_lists ||--o{ item_prices : prices
  products ||--o{ item_prices : priced
  price_lists ||--o{ customers : default_list
  customers ||--o{ customer_item_prices : special
  products ||--o{ customer_item_prices : for
```

## 3. Stock

```mermaid
erDiagram
  stock_entries ||--|{ stock_entry_items : has
  stock_entries ||--o{ stock_entry_batches : lots
  stock_entry_items ||..o{ stock_entry_batches : item_id_NO_FK
  batches ||--o{ stock_entry_batches : in
  products ||--o{ stock_entry_items : of
  suppliers ||--o{ stock_entries : from
  stock_entries ||--o{ stock_entries : amended_from
  stock_counts ||--|{ stock_count_items : has
  products ||--o{ stock_count_items : counted
  categories ||--o{ stock_counts : scope
  stock_entries ||--o| stock_counts : adjusts
  products ||--o{ stock_ledger : moves
  users ||--o{ stock_ledger : created_by
```

## 4. Money and books

```mermaid
erDiagram
  payment_entries ||--|{ payment_allocations : splits
  bills ||--o{ payment_allocations : settled_by
  customers ||--o{ payment_entries : pays
  suppliers ||--o{ payment_entries : paid
  payment_entries ||--o{ payment_entries : amended_from
  cash_sessions ||--o{ cash_movements : in_out
  registers ||--o{ cash_sessions : at
  users ||--o{ cash_sessions : opened_closed_by
  customers ||--o{ loyalty_entries : earns
  bills ||--o{ loyalty_entries : from
  loyalty_entries ||--o{ loyalty_redemptions : spent_in
  bills ||--o{ loyalty_redemptions : on
  customers ||--o{ loyalty_redemptions : by
  gl_entries }o..o{ bills : voucher_type_id
  gl_entries }o..o{ payment_entries : voucher_type_id
  gl_entries }o..o{ stock_entries : voucher_type_id
```

## 5. Access, storefront, sync

```mermaid
erDiagram
  roles ||--o{ users : has
  roles ||--o{ role_permissions : grants
  roles ||--o{ role_pages : shows
  users ||--o{ user_sessions : signs_in
  users ||--o{ attachments : created_by
  customers ||--o{ web_accounts : is
  web_accounts ||--o{ web_orders : places
  documents ||--o{ web_orders : becomes
  users ||--o{ web_orders : proposed_answered_by
  users ||--o{ web_accounts : phone_verified_by
  change_feed }o..o{ bills : table_name_row_id
  sync_conflicts }o..o{ bills : table_name_row_id
  sync_quarantine }o..o{ bills : table_name_row_id
  audit_log }o..o{ bills : entity_id
```

Standalone tables with no relationships: `settings`, `doc_formats`, `doc_sequences`,
`migration_sums`, `discrepancies_seen`, `sync_peers`, `sync_state`, `web_state`.

## 6. Normalisation and safety checks

Key facts: 57 tables, 92 declared foreign keys, 9 `ON DELETE CASCADE` (all header to line
or role to permission), no other cascades. Every table has a primary key. Four are
composite or single non-`id` keys by design (`bill_emails`, `product_photos`,
`product_stock`, `role_pages`).

### Passes

- 1NF: no repeating groups. Bill, document, stock and return lines are child tables.
- Header and line tables cascade on delete, so no orphan lines.
- Natural keys are protected by UNIQUE: `doc_no` on every document type, `bills.idempotency_key`,
  `(bill_id, idx)`, `(document_id, idx)`, `(product_id, sale_unit)`, `(payment_id, bill_id)`,
  `(count_id, product_id)`, `(customer_id, product_id, sale_unit, min_qty)`, `users.username`,
  `roles.name`, `customers.code`, `products.code`.
- Self-references (`amended_from`, `converted_from`, `parent_id`, `parent_product_id`) are real FKs.

### Deliberate denormalisation (acceptable)

| Where | Copy | Why it is safe |
|---|---|---|
| `bill_items`, `sales_return_items`, `document_items` | `product_name`, `hsn_code`, `tax_rate_bp`, `rate`, tax amounts | Snapshot at sale time. Submitted documents are immutable, so a later product edit must not change an old bill. |
| `bill_items.returned_qty`, `loyalty_entries.consumed` | running totals | Derived from child rows. Safe only while a drift detector covers them (see below). |
| `product_stock` | on-hand qty per product | Materialised cache of `stock_ledger`. CLAUDE.md says caches have drift detectors. |
| `bills` totals and tax split | sums of line values | Derived. Same condition. |

### Findings worth acting on

1. `stock_entry_batches.item_id` is not a foreign key. It names a `stock_entry_items` row but
   nothing stops it pointing at a deleted or foreign item. Highest value fix: add
   `REFERENCES stock_entry_items(id) ON DELETE CASCADE` through an additive migration.
2. `product_barcodes.barcode` is not UNIQUE on purpose: a code may sit on several items and
   the scan asks. The `uniqueBarcode` switch enforces it in the service (see `decisions.md`, D11).
   Not a gap.
3. Polymorphic references have no FK by nature: `gl_entries.(voucher_type, voucher_id)` and
   `(party_type, party_id)`, `stock_ledger.voucher_id`, `batch_movements.voucher_id`,
   `cash_movements.source_id`, `document_fulfilments.target_id`, `audit_log.entity_id`,
   `attachments.entity_id`, `bill_items.price_source_id`. They are held only by
   `integrity/links.ts` and the services, so that checker is the single safety net.
   Confirm it covers every one of these pairs.
4. `web_orders.lines_json` and `proposed_json` store lines as JSON text. This breaks 1NF, but
   the storefront order is a proposal that becomes a `documents` row on acceptance, so it is
   a reasonable trade. Do not query into it for reporting.
5. `sales_return_items` has no UNIQUE on `(return_id, bill_item_id)`. A return could list the
   same bill line twice. Check that `returns/reconcile.ts` guards over-return across rows.
6. `bill_payments` and `loyalty_*` have no uniqueness beyond `id`. Duplicates from a retried
   request are prevented only by `bills.idempotency_key` on the parent. That holds as long as
   payments are written in the bill's own transaction.
7. Sync-only tables (`change_feed`, `sync_conflicts`, `sync_quarantine`) key on
   `(table_name, row_id)` strings, so they cannot be FK-checked. Expected.

### Not found

No transitive dependency in the shared catalog or party tables (customer, supplier, product,
category are each a single entity). No comma-separated or multi-valued columns outside the
two JSON columns above. No float columns: money is integer paise, quantities are scaled
integers, tax is basis points.

### Suggested follow-ups

Item 1 is a small additive migration. It needs the `.sql` file, an entry in
`db/migrations.ts` with `EXPECTED_SCHEMA_VERSION` raised, a classification in
`db/migrationKinds.ts`, and a hand edit to `db/schema.ts`. It needs a backfill check
that no existing row has an orphan `item_id` before the FK goes on.
