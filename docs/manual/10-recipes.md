# 10. Recipes for common changes

Step lists for the changes that come up again and again. Each names every
place that must change together, and the test that fails if one is missed.
The chapters before this one say why; these say what.

Always: one change per commit, `npm test` and `npm run typecheck` before
committing, and `cargo test --workspace` if Rust changed. Anything that
touches money, the books, sync or migrations, and anything that changes what
a shop sees, goes to the owner first.

## Add a column

1. A new migration (chapter 4, *Adding a migration: the checklist*): the
   `ALTER TABLE`, a backfill if existing rows should not read as the default,
   and the header comment saying additive or breaking.
2. `MIGRATION_FILES` entry and `EXPECTED_SCHEMA_VERSION`.
3. The column in `packages/core/src/db/schema.ts`, with `money(...)` or
   `qtyCol(...)` if it holds paise or a quantity.
4. If it has a default and the table is replicated and the migration is
   additive: a line in `REVIEWED_DEFAULTS` saying why the default is true of
   every row an older till could pass on. If you cannot honestly write that
   line, the migration is breaking.
5. If it is on a document table and part of what the document *is*: add it
   to `FROZEN` (`integrity/docstatus.ts`) and to that table's
   `_submitted_is_final` trigger, by recreating the trigger in the same
   migration.
6. `npm run schema:doc`.
7. Read and write it through the service that owns the table, never from a
   screen.

Tests that catch a miss: `schemaParity`, `migration-files`, `schemaDoc`,
`submittedIsFinal`.

## Add a table

As above, plus:

- **Replicated?** Give it `rev`, `origin_id`, `created_at`, `updated_at`, a
  `bump_rev_` trigger and three `feed_` triggers (copy them from migration
  095). Add it to `REPLICATED` in `domain/replicaShape.ts`, **after every
  table it points at**. If it is a line table of a document, list it in that
  record's `lines` and make its triggers feed the parent.
- **Local only?** Add it to `NOT_REPLICATED` with the reason.
- An index behind every foreign key.

Tests: `replicaShape` (it must be decided one way or the other, in an order
the foreign keys allow), `schemaLint` (an index behind each foreign key).

## Add a kind of document

The biggest recipe. A new document (a delivery note, say) needs:

1. **Its tables**, by the recipe above: a header with `docstatus`
   (`CHECK (docstatus IN (0, 1, 2))`), `doc_no` `UNIQUE`, `posting_date`,
   `created_by`, `amended_from`, `rev`, `origin_id`, and its lines.
2. **The submitted-is-final trigger** for the header, as in migration 059.
3. **`DOCUMENT_TABLES` and `FROZEN`** in `integrity/docstatus.ts`.
4. **A number**: a new `DocType` and letter in `MARK`
   (`services/numbering.ts`). Numbers are per register and fiscal year.
5. **The service**, as a folder if it will grow
   (`services/<thing>/create.ts`, `submit.ts`, `cancel.ts`), with
   `requirePermission`, `assertCanApply`, `recheckDocStatus` inside the
   transaction, `closedFor` on cancel and on any date a person chooses, and
   `writeAudit` (chapter 3, *How a service is written*).
6. **Permissions**: a resource in `RESOURCES` if none fits, the capabilities
   the service checks in `ENFORCED`, seeded in `ROLE_TEMPLATES`, and a page in
   `PAGES` if it has a screen.
7. **If it moves stock**: `postMovement` for each line inside the
   transaction, and `reverseVoucher` on cancel. If two tills could cancel it
   apart, add its voucher type to `REVERSED` in `stockReversals.ts`.
8. **If it posts to the books**: a builder registered with `voucherKind(...)`
   (`services/ledger/kinds.ts`): `build` (its balanced lines), `missing`
   (how to find one without entries), `reversalStock` if cancelling moves
   stock. Add the type to the database's list of known voucher kinds in the
   migration (087 made `gl_entries_voucher_type_is_known`), and tell
   `pointsAtNothing.ts` where its id points. Call `postVoucherGl` at submit
   and `reverseVoucherGl` at cancel, in the same transaction.
9. **If a cache depends on it**, register an `afterMerge(...)` step beside it.
10. **Reports and GST**: if it is a sale or a credit, decide whether it
    belongs in GSTR-1 (`repos/reports/gstr1.ts`) and say so in a test.
11. **The screen**, its print layout, and a help article.

Tests to add: submit and cancel; double submit posts once; the books balance
(`generalLedger`-style); cancelled on two tills; a closed period refuses its
cancel; a role without the permission is refused.

## Add a permission check

1. `await requirePermission(db, input.actorId, '<resource>', '<capability>')`
   at the top of the service.
2. Add the capability to `ENFORCED[resource]` in
   `integrity/permissions.ts`.
3. Decide which seeded roles get it (`ROLE_TEMPLATES`), and whether
   `services/upgrade.ts` should grant it to existing shops' roles.
4. Hide or disable the control on the screen for a role without it.

Tests: `servicePermissions` (services against `ENFORCED`),
`permissionsHonest` (screens against `ENFORCED`).

## Add a shop setting

- **One value about the shop** (all tills): a key in `settings`, read with
  `getSetting`, written by a service that checks `settings.write` and writes
  an audit row. It replicates by itself.
- **One value about this machine** (printer, which counter, backup folder):
  the device store (`apps/pos/src/core/device.ts`), never `settings`. If an
  old build kept it in `settings`, move it with `deviceSettings.ts`:
  machine first, then remove the shared row.

## Add a feature switch

A switch hides something a shop may not want to fill in. It never deletes
data and never makes a scan worse.

1. `services/features.ts`: the key in `Features` and `FEATURES_OFF`, its
   setting name in `SETTING`, and its label in `LABEL`.
2. `domain/featureList.ts`: the entry, with which packs switch it on.
3. The screens: hide the editor when it is off. The data stays.
4. If existing shops already use what it controls, a migration turns it on
   for them (as 011 did), so "never said" still means "never used".

Test: `featureList` (every switch listed once, packs differ),
`switches`.

## Add a way to pay

Since migration 095, ways to pay are rows in `payment_methods`, each naming
the account its money lands in. A new one is a row seeded by a migration with
a fixed id and timestamp (so every till writes the same row), with
`on_bills`, `on_payments`, `on_refunds` saying where it may be used. Check
the ledger builders (`services/ledger/vouchers.ts`) post it to the right
account, and that the cash drawer counts it only if it is cash.

## Add an account to the books

A shop's own account (a bank, an expense head) is added with `addAccount`
in `services/accounts.ts`. At the time of writing no screen calls it yet. A new
**built-in** account is a row in a migration (as 089 did) with `built_in = 1`,
and its key in `ACCOUNTS` (`domain/ledger.ts`) for the builders to post to.
Never rename a key; renaming the `name` is fine.

## Add a report

1. A query in `repos/reports/` (or a new file there), reading **submitted
   documents only**, filtered with `scope.ts` (`soldIn`, `onRegister`).
2. Typed builder unless it cannot be said; `// raw:` with a reason if not.
3. Re-export it through `repos/reports.ts` (the `Reports` namespace).
4. A tab or card in `apps/pos/src/pages/reports/`, and a CSV export through
   `Reports.toCsv` if a CA will want it.
5. A test against `tools/fixtures/real-shop.db` or a seeded shop
   (`reportsAgainstRealShop.test.ts` shows how).

## Change what a receipt or invoice says

- **Roll receipts**: `domain/receipt.ts` and `domain/receipt/` build the
  lines; `apps/pos/src/core/print.ts` turns them into bytes.
- **A4 invoices**: `domain/invoiceHtml.ts`, and the shop's own layouts in
  `docFormat.ts`, `printBlocks.ts`, `htmlTemplate.ts`.
- **Words** that may be in Tamil: `docWords.ts`, `wording.ts`. The owner
  proofreads every Tamil string.
- Anything the law requires on a tax invoice (Rule 46): check
  `rule46.test.ts` still passes, and add to it.

Tests: `receipt`, `receiptFormat`, `receiptTamil`, `invoiceHtml`,
`printBlocks`, and in the app `receiptPrinter`.

## Add a label layout

As done for the Novajet 40L and the two-across roll in 0.9.1:

1. `packages/core/src/domain/labels.ts`: a new id in `LabelLayout`, and its
   entry: page size, columns and rows, label size, top and left margins, and
   the gaps, all in millimetres, **from the maker's own table**, not
   measured off a sheet.
2. `packages/core/test/labels.test.ts`: pin its geometry, and for a roll the
   page size and how many pages a number of copies makes.
3. `apps/pos/src/pages/inventory/LabelsDialog.tsx` picks it up from the
   list. A sheet (more than one row) offers "skip used labels"; any layout
   with more than one label on a page offers the line-up panel.
4. Print a test sheet to PDF and hold it against a real sheet before
   shipping.

## Add a Tauri command

Chapter 7, *Adding a command*.

## Add an after-merge repair

When a figure is a cache of rows that travel separately:

1. Beside the feature's own code, call `afterMerge({ name, order, scope,
   repair, prepare? })` (`services/sync/afterMerge.ts`).
2. `scope` picks the ids to look at from what arrived; `repair` puts them
   right and returns how many it found and **left**, because the only
   correction available would give away money or points.
3. Make sure the module is imported when core loads.

Test: `afterMergeGuard` (every step registered, sync imports no feature).

## Add a help article or release notes

- Help: `apps/pos/src/help/articles.ts`. Written for a shopkeeper:
  what to press, in order, in plain words. `helpArticles.test.tsx`.
- Release notes: a new entry at the top of
  `apps/pos/src/help/releaseNotes.ts` for the new version only. Never edit a
  shipped version's entry.

## Change the merge or sync

Do not start with the code. Start with a failing test in the smallest layer
that shows the fault (chapter 5, *Testing sync*): two databases in
`packages/core/test`, then virtual tills if it needs sockets. Then the fix.
Then run the whole bench. Then ask the owner.
