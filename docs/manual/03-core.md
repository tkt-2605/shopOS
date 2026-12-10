# 3. Core, area by area

`packages/core` is where the shop's rules live. This chapter is a map of it:
first the habits every service shares, so you can read any of them, then
each published area in turn, with what is in it, how the main flows go and
what to watch for.

Sync gets a chapter of its own (chapter 5), and the database a chapter of its
own (chapter 4), so here they are only placed on the map.

## How a service is written

Open any file in `src/services/` and you will find the same shape. Learn it
once.

### The signature

```ts
export async function cancelBill(
  db: SqlDriver,
  input: { billId: string; reason?: string; actorId: string; now?: Date },
): Promise<CancelBillResult>
```

- **First argument, the database.** A `SqlDriver` (`src/db/driver.ts`): the
  till's driver that talks to Rust, the Node driver in tests, or a
  transaction handle. A service never knows which.
- **Second, one input object.** It always carries `actorId`, the signed-in
  user, because the service checks permission and writes the audit log
  itself. It often carries `now?: Date`, so a test can fix the time without
  faking the whole process clock (chapter 2, *Dates*).
- **The result is a union** that says what happened.

### Refusals are returned, faults are thrown

A service answers two kinds of "no" in two different ways, and the
difference matters:

- **A refusal a person can act on** is returned as a value:
  `{ ok: false, code: 'HAS_RETURNS', returnCount: 2 }`,
  `{ ok: false, code: 'PERIOD_CLOSED', closedThrough: '2026-11-30' }`. The
  screen reads the `code` and explains it. These are expected: a customer
  over their credit limit, a bill with returns against it, a closed month.
- **Something that should not happen** is thrown: a `PermissionError` (the
  screen should have hidden the button), a `DocStatusError` (the document
  is not in the state the caller thought), an unbalanced posting, an unknown
  id. A throw inside a transaction rolls it back.

A transaction only rolls back on a throw, so a refusal returned halfway
through several writes would leave the earlier ones in place. Where one change
is several writes that must all land or none, wrap them in `allOrNothing`
(`services/allOrNothing.ts`): its `refuse()` throws the refusal past the
transaction, undoing everything, and hands the same result back to the
caller as if it had been returned. The atomicity audit of 13 November found
four places that had been left half-written this way.

### The order inside a service

Almost every service that changes something goes in this order:

1. `requirePermission(db, input.actorId, resource, capability)`.
2. Load what it needs and check the document's state (`assertCanApply`).
3. Ask the refusals a person can act on (closed books, credit limit,
   returns, stock), returning a refusal if any applies.
4. Open **one** transaction with `db.transaction(async (tx) => …)`.
5. Inside it, first `recheckDocStatus`, then do the writes: the document's
   rows, the stock movements, the money, the books (`postVoucherGl`), and the
   audit row (`writeAudit(tx, …)`).
6. Return `{ ok: true, … }`.

Where a check reads something another writer could change before the
transaction (stock on the shelf, a credit balance, what is left of an order
to convert), the check is made **inside** the transaction instead. `submitBill`
asks everything inside; read its header comment for why.

The audit row is written through the same `tx` handle, never its own, so a
change that rolls back leaves no audit row claiming it happened
(`integrity/audit.ts`).

### Ids, devices, deletion

- **Ids** are UUIDv7 from `newId()` (`src/ids.ts`): time-ordered, so they
  index like a sequence, and random enough that two tills offline never mint
  the same one. Within one millisecond each id is the last plus one, because
  the stock ledger is replayed in id order and every till must agree on it.
- **The device** is set once at start-up (`setDeviceId`, `src/device.ts`) by
  the app, from an id Rust minted outside the database. Core never invents
  one. Rows record which device made them where it matters (`device_id`,
  `origin_id`).
- **Nothing a document references is hard-deleted.** `integrity/links.ts`
  counts what points at a record before a delete is allowed, and says where
  ("used on 14 bills") rather than failing on a foreign key. A product that
  has been sold is retired (`is_active = 0`), never deleted; one that never
  appeared on anything is deleted with `deleted_at`, which syncs like any
  edit. `services/products.ts` and `productRemoval.ts` explain the
  difference at length.

### Big services are folders

When a service outgrew one file it became a folder of stages, and the old
file name stayed as a short file that re-exports them, so no caller had to
change. `services/billing.ts` (22 lines) re-exports `billing/draft.ts`,
`submit.ts`, `cancel.ts`, `amend.ts`, `correct.ts` and the rest. The same
for `returns`, `payments`, `documents`, `registers`, `pricing`, `sync`,
`ledger`, `discrepancies`. The file at the top always has a comment listing
its pieces. The architecture test caps every file at 600 lines, so this is
how a growing service stays readable.

### Settings and feature switches

- `services/settings.ts`: `getSetting` and `setSetting` on the `settings`
  table, one key and one value. It replicates, so a setting is a fact about
  the shop. It imports nothing else, so anything can read a setting without
  dragging in other services.
- `services/deviceSettings.ts` and the app's device store: facts about one
  machine (its printer, which counter it is, where backups go) do **not**
  belong in `settings`, because a replicated printer setting would print one
  till's bills on another's printer. The rule when moving one: write it to
  the machine first, and only then remove the shared row.
- `services/features.ts`: the switches a shop chooses. Six are listed in
  `domain/featureList.ts` (`multiBarcode`, `uniqueBarcode`, `tieredPricing`,
  `unitPrices`, `batchExpiry`, `uniquePhone`) with five packs that set
  several at once (Simple, Retail, Wholesale, Pharmacy, Construction), plus
  the `onlineOrders` add-on, which only a licence grants. The same file holds
  single-choice settings: the stock policy, the round-off rule and the tax
  scheme (regular, composition, unregistered). Two rules: turning a feature off
  hides its editor and **deletes nothing**, and **a scan never gets worse**
  (a barcode already printed keeps finding its item).

## The areas

Core is published in eight areas (`packages/core/package.json`, `exports`,
and `src/api/*.ts`). Each `api` file only re-exports. Code outside core
imports from these, for example `import { submitBill } from
'@shopos/core/sales'`.

| Area | What it holds |
|---|---|
| `foundation` | Money, quantities, ids, dates, the database, document states, permissions |
| `catalog` | Items, prices, units, barcodes, groups, variants, import, finding things |
| `sales` | The counter: bills, returns, the khata, loyalty, quotations and orders, printing |
| `stock` | The shelf: stock, counts, batches, valuation, suppliers and what is owed to them |
| `books` | The ledger, closing a period, GST returns, the reports |
| `shop` | The shop itself: profile, staff and roles, counters, features, licence, backups, updates |
| `sync` | Tills talking to each other (chapter 5) |
| `web` | Orders from the storefront |

### foundation

The ground everything stands on, all covered in chapter 2: `money.ts`,
`quantity.ts`, `dates.ts`, `clock.ts`, `ids.ts`, `device.ts`,
`integrity/docstatus.ts`, `integrity/permissions.ts`. It also carries the
database layer (`src/db/`: the driver interface, `migrate`, the typed
`schema.ts` and the `q()` query builder, chapter 4) and the migration kinds
that decide whether two tills on different versions can sync.

### catalog

**Items.** A product (`products`) has a base unit, a base rate, an MRP, a tax
rate and HSN code, optionally a cess, a cost price, and switches such as
no-discount, no-loyalty, no-return and open price. Services:

- `products.ts`: retiring and bringing back. Read its header for why a sold
  item is never deleted.
- `productRemoval.ts`: removing many at once, deleting what nothing points at
  and retiring the rest, and handling variant families together.
- `barcodes.ts`: the codes an item answers to. One item may have several
  (the maker's EAN, the shop's own tag, the old packaging). Since 069 one code
  may also be on several items (a maker that reuses an EAN on two pack
  sizes), and a scan then asks which. `products.barcode` is the primary, and
  this module is the only writer of the pair. The `uniqueBarcode` switch
  forbids sharing.
- `grouping.ts`: categories (what an item is: stationery, cold drinks) and
  variant links (what it is a version of).
- `variants.ts`: one item in several versions, such as a pen in three
  colours. Each colour is its own product, because three colours on the shelf
  are three stock counts. The parent becomes the family's name and is not
  sold itself. With `family_price` on, the colours follow the parent's price,
  tax and cost.
- `customFields.ts`: the shop's own fields (091), switched off rather than
  deleted.
- `itemUqc.ts`: the unit code an item is counted in on the GST return.

**Prices.** The reading side is `domain/pricing.ts`, `resolvePrice()`, which
decides a line's rate in strict order:

1. a rate agreed with this customer for this item (itself a quantity ladder);
2. the customer's own price list, best matching quantity;
3. the default price list, best matching quantity (the item's quantity breaks);
4. the item's base rate.

Two more sources never come from the resolver: `manual_override` (a cashier
typed it, which needs `price_list.write`) and `order_rate` (a quotation or
order promised it, and that outranks everything). The rule that produced a
price is written on the bill line (`price_source`, `price_source_id`),
because "why is it this price?" cannot be answered later once the lists have
moved on.

The writing side is `services/pricing/`: `units.ts` (sale units and how many
base units each holds), `lists.ts`, `itemPrices.ts`, `customerPrices.ts`,
`ladders.ts` (quantity breaks) and their CSV forms. `repos/pricing.ts` reads
what the counter needs.

**Below cost.** `belowCost.ts` is asked at every place a price is set or a
sale made, and refuses a price under what the item cost, for everyone. A role
with `below_cost` `write` (Admin by default) may go ahead after saying so,
and each time is written to the audit log with the prices and costs.

**Getting a catalogue in.** `import.ts` reads a spreadsheet in two steps:
`planImport` decides row by row what it *would* do and writes nothing;
`applyImport` carries out that plan in one transaction. Matching is barcode
first, then exact name, and nothing fuzzier, because a wrong match quietly
overwrites another item's price while a duplicate is only visible clutter.
`customerImport.ts` and `supplierImport.ts` do the same for people.

**Finding things.** `repos/catalog.ts` and `repos/catalog/`:
`searchProducts`, `findByBarcode`, `scanChoices` (what a scan offers when a
code fits several items or a family), customer search, the bill list and a
bill's detail.

### sales

**A bill, from cart to cancellation.** `services/billing/`:

| File | Stage |
|---|---|
| `types.ts` | What callers pass and get back |
| `price.ts` | Prices and taxes the lines against today's lists and the customer's rates, before anything is written |
| `draft.ts` | `createBill` and `saveDraft`: writes the draft. Called again as the cashier works, so a bill survives a crash or a power cut |
| `submit.ts` | `submitBill`: numbers it, takes stock off the shelf, takes the money, posts the books |
| `cancel.ts` | `cancelBill`: undoes it |
| `amend.ts`, `correct.ts`, `correctGuards.ts` | Editing an issued bill: a draft that replaces the original when paid |
| `guards.ts` | The refusals: not issuable as an invoice, over the credit limit, short on the shelf, below cost, a counter another till has taken |
| `tender.ts` | Posting each payment into the open drawer |
| `stock.ts` | Taking goods off the shelf, by batch where there are batches |
| `load.ts` | Reading what the stages need |

What `submitBill` does, in order, all inside one transaction:

1. If an `idempotencyKey` was given and a bill already has it, return that
   bill as it is: a second press of the button is not a second sale.
2. Check the bill is a draft, then check again inside the transaction.
3. Decide the date (the day it is issued, or the original's for a correction)
   and, for a correction, cancel the original first.
4. Refuse what cannot be an invoice (`refusedAsInvoice`).
5. Plan any loyalty points being spent.
6. Check the payments: each positive, no "loyalty" tender, cash tendered at
   least what is due. They must add up to the grand total exactly, or
   `PAYMENT_MISMATCH`.
7. Credit needs a customer, and must fit their limit.
8. Check the shelf (`shelfFor`): refuse, warn or say nothing, by the shop's
   stock policy. The default is to warn and sell.
9. Check below cost.
10. Work out the points earned.
11. Make sure this till still holds the counter, and take the next number.
12. Take the goods off the shelf, post the tenders into the drawer open
    **now** (not the one open when the cart was started), mark the bill
    submitted with its copy of the customer's tax details.
13. If it came from an order, mark the order's lines fulfilled.
14. Post the books.
15. For a correction, settle what was paid on the original against it.
16. Write the audit row.

A held bill is simply a draft (`services/drafts.ts`). It moves no stock,
posts nothing, takes no number, and survives the machine being switched off.

**Returns.** `services/returns/`, with the whole policy in the header of
`returns.ts`. The refund is what was paid, not the list price, so a
discounted item comes back at its discounted price. The other lines'
shares of a bill discount are not re-spread. The last return on a line pays
out the remainder, so partial returns add back to the line exactly. The
money goes back in the ways it was paid (`domain/returns.ts`), and the money
comes out of today's drawer.

**Payments and the khata.** `services/payments/`: `receipts.ts` takes a
customer's payment and cancels one; `outstanding.ts` says what is owed;
`advance.ts` is money held before anything is billed; `khata.ts` is the rest
of the book (opening balances, write-offs, the list of receipts);
`account.ts` puts it all on one statement. What a customer owes is worked out
from the documents, not kept as a number that could drift.

**Customers.** `customers.ts`. Two identities: the code (C0001, or whatever
the shop already writes in its book) is unique and generated if not given;
the phone is how a customer is found at the counter, and whether two may
share one is the shop's choice (`uniquePhone`). The state code decides CGST
and SGST against IGST; if not given, it comes from the GSTIN, or else the
shop's own state.

**Loyalty.** `domain/loyalty.ts` holds the rules (earning, monthly targets,
spending with `planRedemption`); `loyaltyLedger.ts` holds four cached figures
to their records after a merge, each corrected only in the direction that
cannot give a customer points the shop did not give. Read its table.

**The drawer.** `cash.ts`: a cash session per counter, opened and counted
closed. Every tender is recorded, but only cash moves the drawer. Money
posted into a closed session throws `CashSessionClosedError`, because it
would be in no count anybody makes.

**Quotations and orders.** `services/documents/`: one engine for quotations,
sales orders and purchase orders. Nothing here moves stock or posts to the
books. Prices come from the same `resolveLinePrice` and `computeTotals` the
counter uses. `convert.ts` turns one into the next (quotation, order, bill)
in one transaction, carrying the quoted rates across on purpose.

**Printing.** The content is decided in core and drawn by the app:
`domain/receipt.ts` and `domain/receipt/` (the roll receipt),
`domain/invoiceHtml.ts` (the A4 invoice), `domain/docFormat.ts`,
`htmlTemplate.ts` and `printBlocks.ts` (a shop's own layouts, stored by
`services/formats.ts`), `docWords.ts` and `wording.ts` (the words on them, in
English or Tamil), `labels.ts` (shelf labels and sheets).

**Bills by email.** `billEmails.ts`: the main till alone sends every bill for
customers who asked for one, so no two tills send the same bill. Rust's outbox
does the sending.

### stock

**The shelf.** `services/stock.ts`. `postMovement(tx, posting)` is the one
way stock moves: it appends to `stock_ledger` and updates the `product_stock`
cache in the same transaction, with the value the movement carried. If
`recomputeStock()` ever finds drift, something wrote stock outside this
module. `checkAvailability` is the preflight, and `reverseVoucher` posts
the mirror of a document's movements when it is cancelled.

**Goods in and out.** `stockEntry.ts`: a purchase, opening stock, an
adjustment or wastage, each as a stock entry document. Purchases and opening
stock must be positive; wastage is always stored as a loss whatever sign
arrives. A purchase line can carry a batch, an expiry, its own MRP and
selling price, and the GST the supplier billed. `stockEntryEdit.ts` corrects a
posted entry the usual way, by cancelling and replacing it.

**Supplier bills.** `purchases.ts` works out the GST on a supplier's bill
(IGST when the supplier is in another state). Whether that GST is part of
what the goods cost depends on the shop: a registered shop claims it back,
so it is not; a composition or unregistered shop cannot, so its stock is
valued with the tax in. `payables.ts` is what the shop owes each supplier,
always worked out (carried-over balance plus bills, less payments) and never
kept. `suppliers.ts` is the suppliers themselves.

**Counting.** `stockCount.ts`: a sheet opened at a moment records what the
system believed then, and on submit posts the **difference** found, not the
number counted, so sales rung up while people were counting are not erased.
It produces an ordinary adjustment entry, so there is only one path into the
ledger.

**Batches.** `batches.ts`: which batch each unit belongs to, beside the stock
ledger, which knows nothing of them. Documents call in at four points only
(goods received, sold, returned, and any of those cancelled), so the module
can be pulled out without breaking them. A batch's balance is the sum of its
movements, with no cache to drift. The `batchExpiry` switch changes what a
person is asked, not what the books do.

**Cancelled on two tills.** `stockReversals.ts`: when two tills each cancel
the same document while apart, each writes its own reversing movements, and
after a merge the shelf is one unit too high. The extra set (the one from the
higher device id) is answered with a movement that takes it back, with an id
derived from the row it answers, so every till writes the same row.

**Reorder and history.** `repos/reorder.ts`, `lowStock.ts`,
`productHistory.ts`, `stockEntries.ts`, `costs.ts`, `shortfalls.ts`.

### books

**The ledger.** `domain/ledger.ts` is the rule that every posting balances,
and the built-in accounts. `services/ledger.ts` posts and reverses;
`services/ledger/vouchers.ts` builds each document type's lines;
`ledger/kinds.ts` says how each kind's missing entries are found;
`ledger/post.ts` writes them. `services/accounts.ts` lets a shop add its own
accounts (a bank, an expense head) since 089. `repos/ledger.ts` reads:
`trialBalance`, `profitAndLoss`, `balanceSheet`, `generalLedger`,
`partyBalance`, `ledgerChecks`. Chapter 2 has the rules.

**Closing a period.** `services/books.ts`, also in chapter 2.

**Reports.** `repos/reports.ts` and `repos/reports/`: `scope.ts` (the date
range and the counter filter every report shares), `sales.ts`, `gst.ts`,
`margin.ts`, `purchases.ts`. Every figure is read from submitted documents
only, so a report and the bill list never tell two different stories.

**GST returns.** `repos/reports/gstr1.ts` reads a period's documents for the
whole shop (never one counter: a return of one till's bills under-declares),
and `domain/gstr1.ts` builds the GSTR-1 from them. `domain/hsn.ts`,
`gstin.ts`, `states.ts` and `taxScheme.ts` (regular, composition,
unregistered, and what each prints) support it.

**Discrepancies.** `services/discrepancies.ts` and its folder: everything in
the shop's records that does not add up, in one list (chapter 2).

### shop

**Who the shop is.** `shop.ts`: name, address, phone, GSTIN, state. The
state code matters most: without it every sale is taxed as local.
`setup.ts` lists the steps a new shop has still to do, each read from the
shop's own data rather than a box ticked. `bootstrap.ts` brings an empty
database to a usable state and is safe to run on every start; `upgrade.ts`
does what a new version needs to an existing shop (such as which roles see a
new screen) without overriding a choice the owner made; `seed.ts` makes the
demo data.

**Staff.** `auth.ts`: username and password, offline, bcrypt. An unknown
name takes as long to refuse as a wrong password. A sign-in is recorded per
machine, not on the replicated user row. `roles.ts`: roles as data.
`recovery.ts`: the owner's one-time recovery code, made at setup and kept on
paper, for a forgotten password with nobody else to reset it.

**Counters.** `registers.ts` and `registers/`: each counter has its own
prefix, so two tills cannot mint the same number. `claims.ts` records which
machine is billing on which counter; `takeRegister` moves one.

**Licence.** `licence.ts`: kept in `settings`, so it replicates, with its
signature, so every till verifies it itself. `extraCounters.ts`: what happens
to extra counters when a plan ends (chapter 2). Signing and the plans are
chapter 8.

**Backups, updates, support.** `backup.ts` decides when to take a backup and
which to throw away; the copying is one `VACUUM INTO` in Rust. `update.ts`
decides whether to install an update: downloading is always allowed,
installing waits for the drawer to close. `readiness.ts` answers "ready to
update?": a damaged file, unbalanced books or unsent changes stop it.
`repair.ts` applies a signed repair pack from support, previewing it first.
`support.ts` records in the audit log that support data was sent.

**Attachments.** `attachments.ts`: photos and documents against a bill, an
entry, a customer or a product. The rows are in the database; the bytes are
files on disk named by their hash, so the same screenshot on two bills is one
file.

### sync

Placed here only so the map is whole; chapter 5 is all of it.
`services/changefeed.ts` reads what has changed since another till last
asked; `services/sync.ts` and `sync/` are the merge, which knows nothing about
networks and is handed a transport, so two real databases can be made to
agree in a test without a socket. `sync/layout.ts` decides which till is the
main. `syncAuth.ts` is pairing.

### web

Orders from the storefront (`services/web/`). `routes.ts` is the storefront's
whole API as one function from a request to a reply; Rust takes the request
off the socket and hands it in, as sync does. `gate.ts` says whether this
till answers at all: the shop's licence must carry `onlineOrders`, the owner
must have turned it on, and this till must be the main. `orders.ts` turns an
order into a sales order; `accounts.ts`, `session.ts`, `google.ts` are the
customer's sign-in; `throttle.ts` limits attempts.

## Where to start for a change

| You want to change | Start at |
|---|---|
| What a bill totals | `domain/billTotals.ts`, then `services/billing/price.ts` |
| Which price a line gets | `domain/pricing.ts` |
| What a bill refuses | `services/billing/guards.ts` |
| What a document posts to the books | `services/ledger/vouchers.ts` |
| How stock is valued | `domain/valuation.ts` |
| What a receipt says | `domain/receipt.ts`, `domain/receipt/` |
| A new switch | `services/features.ts` and `domain/featureList.ts` |
| Who may do something | `integrity/permissions.ts` (chapter 2, *Adding a check*) |
| A report figure | `repos/reports/` |
| A new kind of document | Chapter 10 has the recipe |
