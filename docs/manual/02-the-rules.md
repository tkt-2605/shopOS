# 2. The rules

Every rule in this chapter exists because breaking it once cost a shop money,
a wrong tax return or a day of support. Each section says what the rule is,
where the code enforces it, and which tests hold it there. If you change one
of the files named here, run its tests before anything else.

The rules are layered on purpose. Most are enforced twice: once in a type or
a service, where a mistake is caught while you write it, and again in the
database or a test, where a mistake that got past the first layer is caught
before a shop sees it.

## Money

### The rule

Money is a whole number of paise in an ordinary JavaScript number, branded as
`Money` (`packages/core/src/money.ts`). ₹118.50 is `11850`. There is no float
anywhere a sum is kept, compared or stored.

The reason is practical rather than tidy. A till compares totals for equality
(is this bill paid?), reconciles a drawer count against what the books say,
and files tax returns that must agree to the paisa. `0.1 + 0.2` is
`0.30000000000000004`, and in a till that is a support call.

### How it is enforced

- **The type.** `Money` is `number & { __money }`. A plain number does not
  type-check where `Money` is expected, so a value has to come through one of
  the constructors below. The cast `as Money` exists in the code, but only at
  the edges where a value is read back from the database.
- **The constructors.** `paise(n)` throws a `RangeError` if `n` is not an
  integer or not a safe integer (beyond ±9,007,199,254,740,991). Every
  arithmetic helper (`add`, `sub`, `neg`, `scale`, `allocate`) goes back
  through `paise()`, so a fraction cannot appear halfway through a sum.
- **The database.** Every money column is `INTEGER` in a `STRICT` table, so
  SQLite refuses a `REAL` outright. `docs/schema.md` shows the types.

### The functions you will use

| Function | What it does | Watch out for |
|---|---|---|
| `paise(n)` | Wraps an integer as `Money`, or throws | Use it for anything computed |
| `rupees(n)` | `Math.round(n * 100)` | For literals in tests and seeds only: it goes through a float |
| `parseMoney(text)` | Reads what a person typed: `"1,234.50"`, `"₹12"`, `"-5"` | Reads the digits, not a float. A third decimal rounds half away from zero on the digit itself, so `"0.285"` is 29 paise, where `Math.round(0.285 * 100)` gives 28. Returns `null` for anything it cannot read |
| `add`, `sub`, `neg`, `cmp`, `min`, `max` | What they say | |
| `scale(m, ratio)` | Multiplies by a plain ratio, rounding half away from zero | The only way a ratio should touch money |
| `allocate(total, weights)` | Splits an amount in proportion, losing nothing | Leftover paise go to the largest fractional parts, so the parts always add back to the total. Used for prorating a return or a bill discount across lines |
| `format(m)`, `formatWithSymbol(m)` | `1,23,456.50` in Indian grouping, with or without ₹ | For display only |
| `inWords(m)` | "Rupees One Lakh Twenty Three Thousand … Only" | Indian grouping (crore, lakh), and paise included, because the words are what a customer and a shop fall back on when the digits are argued about |
| `toRupees(m)` | Divides by 100 | Display and export only. Never do arithmetic on the result |

### Rounding

There are exactly three places a fraction of a paisa can arise, and each
rounds once, in one place:

1. **Tax back-derived from a price** (`domain/tax.ts`, below).
2. **A ratio applied to money** (`scale`, `allocate`).
3. **The bill's round-off** to the rupee, if the shop asked for it
   (`domain/billTotals.ts`, setting `round_off_rule`, default `none`). It moves the
   grand total and nothing else, and the difference is written to
   `bills.round_off` and posted to the Round off account, so the total is
   always "what the lines come to, plus the adjustment".

If you find yourself writing `Math.round` on money anywhere else, stop: one
of the three above is the place for it.

### Tests

`money.test.ts` (including a fuzz of random `allocate` splits that must
never lose a paisa), `rounding.test.ts`, `billTotals.test.ts`,
`refundSplit.test.ts`.

## Quantities

### The rule

A quantity is an integer scaled by 10,000 (`QTY_SCALE`, in
`packages/core/src/quantity.ts`), branded as `Qty`. 1.5 kg is `15000`; one
pen is `10000`. Four decimals is enough for grams in a kilogram and
millilitres in a litre, with room to spare.

This one also came from a real failure: in the system ShopOS replaced, the
stock check before a sale was done in floats, and it refused to sell
fractional-kilogram items the shop actually had.

### Base units and sale units

A product is stocked in one **base unit** (a piece, a gram, a millilitre) and
may be sold in several **sale units** (a box of 10, a kilo). A bill line keeps
both: `bill_items.qty` is what the customer asked for in `sale_unit`, and
`base_qty` is the same amount in base units, which is what the stock ledger
moves. `toBaseUnits(saleQty, baseUnitsPerSaleUnit)` converts, rounding once.

Anything that moves stock or compares against stock works in base units.
Anything shown to the customer or printed on the bill uses the sale unit.

### The functions

| Function | What it does |
|---|---|
| `qty(n)` | Wraps a scaled integer, or throws (not an integer, or not safe) |
| `fromUnits(1.5)` | `15000` |
| `parseQty(text)` | Reads what a person typed, or `null` if it is not a number |
| `toUnits`, `formatQty` | For display: `formatQty(15000)` is `"1.5"` |
| `hasAtLeast(onHand, wanted)` | The stock check. Exact, because both are integers |

### A known sharp edge

`parseQty` reads the text through `Number()` and `fromUnits`, so a very large
number does not come back as `null`: it reaches `qty()` and throws
`RangeError: qty out of safe range`. A 13-digit barcode scanned into a
quantity box is enough (13 digits times 10,000 is past the safe range). This
is on the cleanup list as a behaviour change for the owner to approve, not
something to fix in passing.

### Tests

`unitPricing.test.ts`, `boxPrices.test.ts`, `sellingShort.test.ts`,
`oversell.test.ts`.

## Tax

### The rule

A tax rate is an integer in **basis points**: 18% is `1800`, 2.5% is `250`
(`BP_SCALE = 10_000` in `domain/tax.ts`). The tax on every line is worked out
by `splitTax(lineTotal, rateBp, supply, cessRateBp)`, and nowhere else.

### What splitTax does, and why

Indian retail prices include tax: the price on the shelf is what the customer
pays. So the taxable value is derived backwards from the line total:

```
taxable = round(lineTotal × 10000 / (10000 + rate + cessRate))
```

Then it splits by the kind of sale:

- **Within the state** (`intra_state`), the tax is CGST and SGST: two levies
  under two Acts, each at half the rate, on the same taxable value. They must
  be **equal**. An invoice reading CGST ₹18.21 and SGST ₹18.22 is wrong on its
  face. So each half is worked out from the taxable value, and the leftover
  paisa goes into the taxable value, not into the tax:
  `taxable = lineTotal − 2 × half − cess`. The halves are equal, and the three
  figures still add up to the price paid.
- **Across states** (`inter_state`), the tax is one IGST and has no halves to
  match, so it keeps the exact back-derived taxable value. The same shelf
  price can therefore have a taxable value a paisa apart in the two cases.
  That is correct, not a bug.
- **Cess**, where a product has one, is backed out of the price together with
  GST and then worked out on the taxable value the same way.

The earlier version computed the total tax and split it, giving the odd paisa
to one side. On the owner's own database that made the halves unequal on 29
of 51 lines. The long comment at the top of `domain/tax.ts` tells the story;
read it before touching the file.

Prices can also be set exclusive of tax (`bill_items.rate_includes_tax = 0`),
in which case the tax is added on top, still in equal halves.

The place of supply, the customer's GSTIN and state are copied onto the bill
when it is submitted (migration 028), so the tax on an old bill can always be
explained from the bill itself even after the customer's details change.

### Tests

`tax.test.ts`, `taxHalves.test.ts` (including the 29 lines that were wrong),
`cessAndRatesBeforeTax.test.ts`, `taxAgainstRealShop.test.ts`,
`gstr1.test.ts`, `returnsInGst.test.ts`.

## Dates

### The rule

A date that names a **business day**, such as a bill's `posting_date`, the
day a drawer was opened, or the day a report covers, comes from
`businessDate()` in `packages/core/src/dates.ts`. It is the calendar date on
the till's own clock, in the till's own time zone.

Never `new Date().toISOString().slice(0, 10)`. `toISOString` is UTC, and India
is five and a half hours ahead of it: a bill rung at 00:30 IST is 19:00 the
previous day in UTC, so it would be filed against yesterday, against a drawer
that has already been counted and closed.

`addDays(iso, n)` moves a business date by whole days, in local terms.

### Timestamps are different

A moment in time, such as `created_at`, `updated_at` or an audit entry, is
stored as a full ISO string in UTC (`new Date().toISOString()`). That is
correct: it names an instant, not a day. The rule is only about turning an
instant into a *day*.

### The two clocks

- `clock.now()` (`packages/core/src/clock.ts`) is the time as sync sees it.
  The sync services read only this, and the test bench gives two tills
  clocks five minutes apart (`twoClocks.test.ts`), because every sync bug in
  that class is invisible while both sides share one machine's clock.
- Billing and audit take their own `ctx.now?.()` and do **not** use
  `clock.now()`. A posting date is a fact about the shop's trading day, not
  something two tills negotiate. Moving it onto the sync clock would let a test
  that skews time for sync reasons file a bill against the wrong day.

### The date on an invoice

A bill is dated the day it is issued, which is the day it is paid (Rule 46(b)
of the CGST Rules). A correction keeps the date of the bill it replaces.
`issueDate()` in `services/billing/correct.ts` decides this, along with the
fiscal year its number belongs to.

### Tests

`dates.test.ts`, `rule46.test.ts`, `twoClocks.test.ts`,
`heldOverNight.test.ts`.

There is no test yet that stops `toISOString().slice(0, 10)` from appearing
in the source. It is on the cleanup list.

## Documents

### The rule

Anything that moves money or stock is a **document**, and a document has a
`docstatus` (`integrity/docstatus.ts`), as in ERPNext:

| Value | Name | Meaning |
|---|---|---|
| 0 | Draft | Being worked on. Moves nothing. May be edited or deleted |
| 1 | Submitted | Issued. Has moved stock, taken money, been printed. Never edited |
| 2 | Cancelled | Was submitted, and has been reversed. Stays on the record |

The only moves (`LEGAL` in `docstatus.ts`):

```
draft     --save-->    draft
draft     --submit-->  submitted
draft     --delete-->  (gone)
submitted --cancel-->  cancelled
```

Nothing else. A submitted document is never edited and never goes back to
draft. A mistake is put right by cancelling it and raising a new one that
points back to it through `amended_from`.

The seven document tables are listed in `DOCUMENT_TABLES`: `bills`,
`sales_returns`, `payment_entries`, `stock_entries`, `stock_counts`,
`documents` (quotations and orders) and `cash_sessions`. The list is written
out by hand rather than derived from the schema, so that adding an eighth is
a decision somebody makes.

### Editing a bill

The Bills screen offers to edit a submitted bill, and that looks like a
contradiction, but it is the rule followed in one step. Editing makes a draft
with `amended_from` set (`amendBill`). The original stays issued while the
draft is worked on. Paying the draft cancels the original and submits the
correction **in one transaction** (`services/billing/correct.ts`), so either
both happen or neither does. The correction keeps the original's date. It is
an `amend` permission on `bill`, held by the administrator alone by default.

### How it is enforced: four layers

1. **The service.** Every service that writes to a document calls
   `assertEditable` or `assertCanApply` before it starts.
2. **Inside the transaction, again.** Between that check and the transaction
   opening, the same call can arrive a second time: a second click on the
   payment button, a retried request. Both read the same draft and both pass.
   So the first thing a submit or cancel does inside its transaction is
   `recheckDocStatus` (`integrity/transition.ts`). Writes are serialised, so a
   read made inside the transaction is the answer, and the second caller is
   refused. Bills also carry an `idempotency_key`.
3. **The merge.** Sync applies another till's rows without calling the
   services, so it needs its own check. `refusedAsSubmitted` refuses an
   incoming row that would turn a submitted or cancelled document back, or
   change any column in `FROZEN` (which document, whose, when, how much, the
   place of supply). `refusedLinesOfSubmitted` does the same for the lines.
   A refused record is put in `sync_conflicts` with a sentence saying why, for
   a person to read. A refusal takes out the whole record, never half of it.
4. **The database.** Migration 059 adds a trigger to each document table that
   aborts the same changes, so that a future service, a repair script or a
   hand edit cannot do what the code refuses either.

What may still change on a submitted document, deliberately: `paid_total` (a
credit bill is paid later), the move to cancelled and the `cancelled_*`
columns, a drawer's counting columns when it is closed, the merge's own
bookkeeping (`updated_at`, `rev`, `origin_id`), and three line columns that
are caches of later documents (`LINE_CACHES`): `bill_items.returned_qty`,
`document_items.fulfilled_qty` and two loyalty columns.

If you add a column to a document table, decide whether it belongs in
`FROZEN`. If it does, add it to `FROZEN` **and** to the table's trigger in a
new migration; `submittedIsFinal.test.ts` fails until the two lists agree.

### Numbers

A document number is unique per register and per fiscal year:
the same number cannot be minted by two tills billing offline, because each
draws from its own register's series (`services/numbering.ts`): the number
carries the register's prefix and the fiscal year, and then a five-digit
sequence. The counters
live in `doc_sequences`, which is deliberately **not** synced: taking either
side's counter would hand two tills the same number. `doc_no` is `UNIQUE` on
every document table.

### Tests

`submittedIsFinal.test.ts`, `submittedIsImmutable.test.ts`,
`checkThenAct.test.ts`, `billCorrection.test.ts`, `corrections.test.ts`,
`cancelledOnTwoTills.test.ts`, `twoTillsOneSeries.test.ts`,
`numberingFloor.test.ts`.

## Ledgers and caches

### The rule

The truth about stock and money is kept in **ledgers**, tables that are only
ever added to. Anything that answers "how much is there now" quickly is a
**cache** worked out from a ledger, and every cache has a check that compares
it with the ledger and can rebuild it.

| Ledger | Holds | Cache built from it |
|---|---|---|
| `stock_ledger` | Every movement of every product, with the cost it moved at | `product_stock` (quantity and value on hand) |
| `gl_entries` | The double-entry books | Trial balance, profit and loss, balance sheet (worked out on demand) |
| `loyalty_entries` | Points earned and spent (`services/loyaltyLedger.ts`) | The customer's points balance |

Both main ledgers refuse an `UPDATE` or a `DELETE` in the database itself:
`stock_ledger` since migration 052, `gl_entries` since 064. A wrong movement
is corrected with a reversing movement, never by changing the first.

### The books

Every submitted document posts its entries to `gl_entries` **in its own
transaction**, after its own rows are written. If the entries cannot be
written, the document is not issued.

- What each kind of document posts is in `services/ledger/vouchers.ts`, one
  builder per document type. **A new document type needs a builder there.**
- `postVoucherGl(tx, type, id)` posts; `reverseVoucherGl` posts the mirror
  image when a document is cancelled. Both are in `services/ledger.ts`.
- `assertBalanced` (`domain/ledger.ts`) throws `UnbalancedPostingError` if
  debits and credits differ by even a paisa, and because it throws inside the
  document's transaction, a document whose books would not add up is never
  issued.
- Entry ids are made from the voucher (`bill:<id>:0`, `bill:<id>:r0` for its
  reversal), so posting the same document twice, or on two tills, writes the
  same rows rather than a second set. That makes posting idempotent.
- The accounts were keys in code (`ACCOUNTS` in `domain/ledger.ts`) until
  migration 089, which made them rows in `accounts` with the same keys as ids,
  so a shop can add its own bank or expense accounts. The 23 built-in ones are
  marked `built_in` and cannot be switched off.

### Stock value

The stock cache stores **value** and derives the rate from it, never the
other way round. `product_stock` holds `qty_on_hand` and `stock_value`; the
average cost is `stock_value / qty_on_hand` when somebody asks for it.

Storing a rate and multiplying it out loses paise on every movement and, worse,
lets the books and the stock ledger drift apart. Storing value keeps the
stock account in the books equal to the stock ledger to the paisa, and
`ledgerChecks` checks exactly that.

The costing rule is moving average, defined once in `movingAverage()`
(`domain/valuation.ts`), and both the live posting path and the rebuild use
it, so the cache and the truth cannot disagree about the arithmetic. Read the
comment on it for the three decisions about selling below zero, which a
shop is allowed to do (it warns by default, `stock_policy`):

- nothing below zero is worth anything;
- goods sold from an empty shelf leave at the last known cost, not at zero,
  so the margin report does not count them as free;
- a delivery that fills a hole is valued at what the units left over cost,
  not spread over the whole delivery.

The old system kept one cost on the product and overwrote it on every
delivery, which made the cost of goods sold depend on today's price instead
of what was paid. That is why every inbound movement now carries its cost.

### Drift detectors

- `recomputeStock` (`services/stock.ts`) replays the stock ledger and reports,
  and optionally repairs, any product whose cached quantity or value differs.
  After a sync it runs only for the products the merge touched; the full
  replay runs as a periodic check.
- `ledgerChecks` (`repos/ledger.ts`) finds unbalanced vouchers and any gap
  between the stock account and the stock ledger.
- `findDiscrepancies` (`services/discrepancies.ts`) gathers everything that
  does not add up into one list the shop sees: refunded twice, paid twice,
  sold below zero, over the credit limit, the books unbalanced, closed books
  changed, sync leftovers. It reads only. Some entries offer a remedy, which a
  person applies.

### Tests

`ledgerAppendOnly.test.ts`, `generalLedger.test.ts` (the books balance
voucher by voucher, agree with the stock ledger, and refuse an unbalanced
document), `valuation-cache.test.ts`, `sellingShort.test.ts`,
`syncLedger.test.ts`, `ledgerOrder.test.ts`, `discrepancies.test.ts`,
`wastageIsALoss.test.ts`, `zeroValueEntries.test.ts`.

## Closing the books

A shop, or its accountant, can close the books through a date
(`services/books.ts`, setting `books_closed_through`). Once a month's GST
return is filed, the documents in it are what was filed, and changing one of
them afterwards changes a return nobody will file again.

What a closed period refuses:

- cancelling a submitted document dated on or before the date;
- posting anything whose date a person chose: a backdated stock entry, a stock
  count, an opening balance.

What it never refuses: today's bill, return or payment. Those are dated today
by the service, so they are always in the open period, and the counter must
keep taking money even if somebody set the date wrongly on another till.

Every guarded service asks `closedFor(db, date)` inside its own transaction
and returns `{ ok: false, code: 'PERIOD_CLOSED' }`, so every screen explains
it with the same sentence (`periodClosedMessage`). Closing today or later is
refused. Reopening is allowed, because an accountant sometimes asks for it,
and both are written to the audit log.

The limit, shared with every offline rule: the setting reaches other tills by
sync, and sync applies rows rather than calling services, so a till that
cancels something before it has heard of the closing is not stopped. The
`closedBooksChanged` discrepancy reports it afterwards.

Tests: `booksClosed.test.ts`, `closedBooksChanged.test.ts`.

## Permissions

### The rule

A service checks permission itself. Hiding a button is a courtesy to the
person at the counter, not a control.

Until 4 October 2026 the screens were the whole of the control: every
service took an `actorId`, wrote it to the audit log, and never asked whether
that person was allowed. Anything that was not a screen (a phone, the cloud,
a script) went straight through.

### The model

All in `integrity/permissions.ts`:

- **Resources**: `bill`, `sales_return`, `payment`, `stock_entry`, `product`,
  `customer`, `supplier`, `price_list`, `cash_session`, `user`, `role`,
  `report`, `settings`, `document`, `below_cost`.
- **Capabilities**: `read`, `create`, `write`, `delete`, `submit`, `cancel`,
  `amend`.
- A **role** holds a yes or no for every resource and capability
  (`role_permissions`), plus the list of pages its sidebar shows
  (`role_pages`). The owner edits roles; the seeded ones (`ROLE_TEMPLATES`:
  Admin, Manager, Cashier and so on) are starting points.
- **`ENFORCED`** lists which capabilities the code actually checks, resource
  by resource. Only those are shown as checkboxes on the Roles screen; the
  rest are blanks with a line saying why. Before this list there were 98
  checkboxes and 11 did anything, and an owner could untick "add customer"
  and watch a cashier add one. A switch that changes nothing is the worst
  thing this product can ship.

### How a service checks

```ts
await requirePermission(db, actorId, 'bill', 'cancel')
```

It reads the user and their role from the database at that moment, not from
what a screen loaded at sign-in, so a role changed on another till binds as
soon as it has synced. It refuses no user, an unknown user and a user who has
been switched off. It **throws** `PermissionError` rather than returning a
refusal, because the screen already hides what a role may not do, so arriving
here refused means something else is wrong.

Pages are the control for reports and most settings: a page a role does not
have is not in the sidebar and cannot be routed to. Closing the books is the
one setting a service refuses on its own, because it stops other people's
work.

### Adding a check

1. Call `requirePermission` at the top of the service.
2. Add the capability to `ENFORCED`.
3. Hide or disable the control on the screen for a role without it.

`servicePermissions.test.ts` fails if a service checks something `ENFORCED`
does not list, or `ENFORCED` lists something no service checks.
`apps/pos/test/permissionsHonest.test.tsx` holds the screens to the same list.

## A licence never stops the shop billing

The plans and why are in chapter 8 and `docs/specs/licensing-and-accounts.md`.
The rule every piece of code must keep:

- **One counter always bills, with the whole shop's books.** A missing,
  expired or broken licence never stops the main till taking money.
- When a plan for several counters ends and its grace is over, the *extra*
  tills become view-only: they stop *starting* a bill, a return, a payment, a
  cash movement or a drawer, and throw `ViewOnlyTillError`
  (`services/extraCounters.ts`). A bill already open may be finished. They
  keep syncing both ways, so nothing a person did on them is stranded.
- A licence's state is worked out per business day, so a till never stops in
  the middle of one.
- A build without the keys to check a licence goes on billing: that is not the
  shop having stopped paying.
- Anything unconfigured fails closed and names the file to edit, with
  `NOT_CONFIGURED`, never `BAD_SIGNATURE` (`config/licensing.ts`).

Tests: `extraCounters.test.ts`, `multiTillGate.test.ts`.

## Offline first

The counter works with the internet down. Two rules follow:

- **No network calls from the webview.** The till's Content Security Policy
  (`apps/pos/src-tauri/tauri.conf.json`) is `default-src 'self' …` with no
  `connect-src`, so `connect-src` inherits `'self'` and a `fetch` to anywhere
  else is refused by the webview itself. `contentSecurity.test.ts` fails if a
  `connect-src`, a remote origin, `eval` or inline script is ever added. Anything that talks to the network
  (sync, the portal, mail, updates) is in Rust and called with `invoke`.
- **Nothing a sale needs may wait on the network.** Licence checks, sync and
  reports all run beside the counter, never in front of it.

## How the code is shaped

`packages/core/test/architecture.test.ts` holds the shape of core, so these
are enforced too:

- no import cycles;
- core never imports Tauri, React or anything from `apps/`;
- `domain/` imports no service, repository or database code;
- no source file over 600 lines;
- no module importing more than 16 others;
- a barrel in `src/api/` only re-exports, and each area is a published entry
  point.

The owner's word for this is a car: parts you can pull out and replace. The
limits are there to keep it that way without anyone having to remember.

## The rules on one page

| Rule | Enforced in | Held by |
|---|---|---|
| Money is integer paise | `money.ts` (`Money`, `paise()`), `STRICT` integer columns | `money.test.ts`, `rounding.test.ts` |
| Quantities are scaled by 10,000 | `quantity.ts` (`Qty`, `qty()`) | `unitPricing.test.ts`, `sellingShort.test.ts` |
| Tax in basis points, equal halves | `domain/tax.ts` (`splitTax`) | `taxHalves.test.ts`, `tax.test.ts` |
| Business days from `businessDate()` | `dates.ts` | `dates.test.ts`, `rule46.test.ts` |
| Submitted is final | `docstatus.ts`, `transition.ts`, migration 059 | `submittedIsFinal`, `submittedIsImmutable`, `checkThenAct` |
| Every document posts balanced books in its own transaction | `services/ledger.ts`, `ledger/vouchers.ts`, `domain/ledger.ts` | `generalLedger.test.ts` |
| Ledgers are append-only | migrations 052 and 064 | `ledgerAppendOnly.test.ts` |
| Store value, derive rate | `domain/valuation.ts`, `product_stock` | `valuation-cache.test.ts` |
| Closed books bind backdating, never today | `services/books.ts` | `booksClosed.test.ts` |
| Services check permission | `requirePermission`, `ENFORCED` | `servicePermissions`, `permissionsHonest` |
| A licence never stops the shop billing | `services/extraCounters.ts` | `extraCounters`, `multiTillGate` |
| No network from the webview | CSP in `tauri.conf.json` | `apps/pos/test/contentSecurity.test.ts` |
| Core stays in parts | | `architecture.test.ts` |
