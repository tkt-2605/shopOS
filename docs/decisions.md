# Decisions and the reasons recorded for them

Collected from `docs/plan.md`, `docs/multi-device.md` and `docs/specs/` (`one-main-till`,
`two-companies`, `licensing-and-accounts`, `billing`, `branches`, `pairing-rethink`,
`progress`). Each entry gives the decision, the reason as the code or spec states it, and
where to read more. Not every dated note in `progress.md` (1,700 lines) is here: the
architectural ones are, and the small feature notes after 20 October are only sampled.

## Architecture

| # | Decision | Why | Source |
|---|---|---|---|
| A1 | One database per shop, never a `tenant_id` column. | The local database is already one tenant, so cloud and local keep one schema. Offline-first forces the partition anyway. The failure that ends the product is shop A seeing shop B's sales: a shared schema is one forgotten `WHERE` from it, a separate file is a wrong connection string. Splitting a shared database later is dearer than merging later. If `tenant_id` appears in a diff, the decision was reversed by accident. | multi-device.md |
| A2 | Every till holds the whole database and they replicate (option B), not one database with terminals (option A). | A would mean tills cannot sell when the host sleeps, which contradicts the product. B is tractable because bills, payments, returns and stock entries are append-only facts that merge by union, and mutable rows are edited rarely (last writer wins on `(rev, origin_id)`). | multi-device.md |
| A3 | Stock oversell is not a merge problem; it is handled by the shop's `stock_policy` (block / warn / allow). | Two people selling the last unit has no algorithm that fixes it. The shop chooses the answer. | multi-device.md |
| A4 | A shop syncs through one main till; a till dials it. Who is the main travels in every hello with an epoch. A change of main is a person's decision. | All-equal tills meant every machine had to listen and meet the firewall, nothing said who answers, a second till was handed the first one's counter, and pairing seeded the whole shop. Tally and most POS systems use one hub. Every till still holds the full books and bills offline. | one-main-till.md |
| A5 | The sync protocol is unchanged by A4. | One pair is the case it always handled, and a hub relaying between spokes is already tested. | one-main-till.md |
| A6 | Joining a shop: nobody types an address or picks a role. The new till asks, the trusted till shows two digits to compare and someone presses Allow. The counter is chosen in that flow, never defaulted. | It matches how people pair phones. It removes the typed address, typed code, ten-minute window and one-attempt rule. Never defaulting the counter protects the books. | pairing-rethink.md |
| A7 | Two companies on one machine are two folders (`shops/<name>/shop.db`, `--shop`), not a column. No `--shop` means the exact old path, byte for byte. | A second GST registration is a separate registrant, so no report spans both. Global UNIQUEs (`doc_no`, `prefix`, `username`, `code`) would become cross-company collisions. A file is unreachable by a query. A build that looked one folder deeper would bootstrap an empty shop on top of a working one. | two-companies.md |
| A8 | Local engine stays `rusqlite`; Turso only through a `SqlDriver` in the headless till. | Turso itself points new projects at its Rust rewrite (beta). The `libsql` crate lacks `prepare_cached` and `column_decltype`, and every backup and restore path is written and proven on rusqlite. The 19-line `SqlDriver` keeps a plain SQLite on a VPS as the fallback. | plan.md §1 |
| A9 | Cloud replica is not a backup; rclone backup is independent. On downgrade the replica is frozen read-only for 90 days, then deleted. | A replica faithfully copies a bad delete. The rclone copy is on storage the shop controls and outlives the vendor. | plan.md §4 |
| A10 | Phone view uses one identity, the shop account on the portal. | The licence has to be issued to someone, and that account also gets downgrade emails. A second auth system is avoided. | plan.md §7 |

## Data model and queries

| # | Decision | Why | Source |
|---|---|---|---|
| D1 | Money is integer paise, quantities scaled x10^4, tax in basis points, no floats. | Exactness; rounding has legal effect on invoices. | CLAUDE.md |
| D2 | Submitted documents are immutable; correction is cancel plus amend, with a fresh number (`amended_from`), not `-1`. | Legal, and the oldest schema rule. It also makes the ledger merge by union. Fresh numbers are safe for sync. | plan.md; progress.md (086) |
| D3 | Invoices snapshot customer GSTIN, address, state and supply type (migration 028). | Joining live `customers` meant editing a GSTIN rewrote every past invoice. | plan.md |
| D4 | Line tables carry copies of product name, HSN and tax rate. | Same reason: an old bill must not change when the product does. (This is the denormalisation in my ER notes.) | plan.md; progress.md |
| D5 | Drizzle is for queries only; migrations stay hand-written; schema file checked by a parity test; Drizzle's own `transaction()` is never called. | `drizzle-kit` would fight 108 feed triggers, `rev` triggers and `defer_foreign_keys`. Its proxy transaction sends bare `BEGIN`/`COMMIT` and bypasses the token `db.rs` watches. Five column-name bugs in one day were the motive. | plan.md §2a |
| D6 | Drizzle rolls out by risk (money paths first), not by file. | All five of that week's column bugs were in money paths. | plan.md §2 |
| D7 | Every migration is classified additive or breaking. N-1 sync is allowed across additive changes. | A staged rollout must not halt the shop's sync. | plan.md §2c |
| D8 | 087 indexes every foreign key and drops five indexes a UNIQUE already covers. Unknown `gl_entries.voucher_type` is refused locally, never when arriving by sync. | sqlite3 `.lint fkey-indexes` rule, held by `schemaLint.test.ts`. A synced row that is refused is stranded. | progress.md |
| D9 | No CHECK on fourteen key-value tables and no `created_at` on line tables. | Either needs a table rebuild, which is breaking, for nothing a shop would see. | progress.md |
| D10 | Multi-step flows (`processReturn`, `splitIntoVersions`, `settleDoublePrice`, ladder and unit price saves) run through `services/allOrNothing.ts`. | An atomicity audit found they could be left half-written. | progress.md |
| D11 | Barcodes are not UNIQUE in the database; "One item per barcode" is an off-by-default switch enforced in the service. A code may sit on several items and the scan asks. | A shop that already shares codes must not be locked out. A synced row is never refused at merge, because it would be stranded. Same reasoning as `uniquePhone`. | progress.md (069, 20 Oct) |

## Sync

| # | Decision | Why | Source |
|---|---|---|---|
| S1 | Merge writes carry an origin (migration 036). A batch for a peer leaves out only entries that came from that peer. | Without it a hub received everything and relayed nothing, so a third till was right on day one and wrong from day two. It also stops two tills handing a row back and forth. | progress.md Row 9 |
| S2 | `rev` guard against no-op rewrites. | `bump_rev` fires when `NEW.rev = OLD.rev`, so a write that changes nothing raises the revision. A ring of three escalated a row from rev 1 to 9 in four laps. | progress.md Row 9 |
| S3 | `changedHere` counts only locally written entries. | Calling a relayed row contested would tell a shopkeeper two people edited one thing. | progress.md Row 9 |
| S4 | A test that exercises one side has tested one side. Sync must be asserted from both ends. | The host-till bug survived 1,047 tests because the joining till always initiated. | plan.md rule 5 |
| S5 | Two tills apart can each give one code to different items; the merge does not refuse it. | Refusing a synced row strands it. | progress.md |

## Licensing and billing

| # | Decision | Why | Source |
|---|---|---|---|
| L1 | A licence never stops the shop billing; one counter always bills with the whole shop's books. Gated features are asserted in a test. | Counter works with the line down; a payment dispute must not stand between a shopkeeper and cash. It also means licensing can fail open. | licensing-and-accounts.md |
| L2 | `multiTill` is gated although it costs the vendor nothing. | The cloud features were unbuilt, so a licence gated nothing sellable. A second counter is the visible value. Rule restated: a licence gates what the vendor sells, never what a shop needs to take money. | licensing-and-accounts.md |
| L3 | Offline-verified Ed25519 token, 30 days' grace, clock-backwards never lapses a shop. | Indian small shops pay by UPI, monthly or yearly, and close for festivals. A month bounds the vendor's exposure to one cycle. | plan.md §3 |
| L4 | When paid time ends: warning week, one final sync, extra counters stop starting money documents from the next business day, main counter keeps billing. | One month of Cloud would otherwise equal a permanent Business licence. The real danger is counters billing after sync stops, which splits stock and the credit book. Built 10 Oct, with extra tills still syncing so nothing is stranded. | licensing-and-accounts.md |
| L5 | Billing decides `paidThrough`; the licence only states it. No remote kill switch. | A failed payment means the next token is not issued, it never reaches into a till. Nothing in core learns "subscription". | billing.md |
| L6 | Payments start manual (UPI recorded in the portal) behind a `PaymentProvider` seam. | A gateway costs KYC, about 2% plus GST and weeks of integration, to solve a problem that does not exist below about thirty shops. A manual payment produces the same row, invoice and licence. | billing.md |
| L7 | Plans (27 Sep): Free is one counter for ever, Business several counters bought once, Cloud monthly. | Fairness to Business buyers; see L4. | billing.md |

## Product and compliance

| # | Decision | Why | Source |
|---|---|---|---|
| P1 | `shop_tax_scheme` (regular / composition / unregistered), Rule 46(f) recipient required at Rs 50,000, Section 34(2) credit-note warning, HSN validated but only warned. | A large share of the market is not regular-scheme. Required fields, never a stopped till. | plan.md |
| P2 | Nothing sells below cost; refused for everybody, the owner can confirm, each time audited. Items with no cost known have no floor. Deliveries are recorded as they came. | Owner chose it over "block always" and "warn only". A stock entry that refuses is a shelf that goes uncounted. | progress.md (20 Oct) |
| P3 | Returns take credit first: what the bill owes on credit comes off the khata before cash goes back. | Decided 15 Nov. | progress.md |
| P4 | Editing an issued bill is admin-only (`bill: amend`), refused with a return, an earlier correction or a closed period. | Decided 29 Nov. Money already paid is freed from the cancelled bill and set against the correction. | progress.md |
| P5 | WhatsApp is a `wa.me` share now; the Cloud API is a cloud-tier feature later. | The API needs Meta business verification, template approval and per-message pricing. None of it is code. | plan.md §9 |
| P6 | Tamil uses Noto Sans Tamil with `rustybuzz`, and a raster for thermal receipts. | Tamil needs OpenType shaping and most ESC/POS printers have no Tamil code page. | plan.md §8 |
| P7 | e-invoicing and e-way bills: design nothing that blocks them, build neither. ERPNext extras (serial numbers, multi-warehouse, cost centres, full chart of accounts) are not built. | Unreachable until a shop crosses the turnover threshold; the "deliberately not building" table is the gate. | plan.md |

## Process

| # | Decision | Why | Source |
|---|---|---|---|
| R1 | Nothing is "on" unless a person can see it work. | The recurring fault was switches that are on and do nothing (`shop_state_code`, `origin_id`, `rev` bumped by 16 of 64 updates). | plan.md rule 2 |
| R2 | Verify against the owner's real database, not only the fixture. | Every bug that mattered was found that way, two by the fixture lying. | plan.md rule 3 |
| R3 | Features land on trunk (`phase-2-foundations`); `sellable` only merges from it at verified release points; tags come from `sellable`. | A solo developer avoids merge trouble if only one branch accumulates work. A commit reaches `sellable` when a person has checked it, not merely when it is green. | branches.md |
| R4 | Installer is `currentUser`; Layer 2 container tests are never a required check; code signing is an OV certificate with a cloud-held key. | `perMachine` would make each update a UAC prompt. Hosted-runner broadcast is unproven. Azure signing is unavailable in India. | plan.md |

## Effect on the earlier schema review

The ER notes I wrote earlier (`docs/er-diagram.md`) need two corrections from this reading:

- Finding 2 (no UNIQUE on `product_barcodes.barcode`) is a decision, not a gap: D11. Remove it.
- The missing `created_at` on line tables and missing CHECKs on key-value tables are decided: D9.

Still without a recorded reason: `stock_entry_batches.item_id` has no foreign key, and
`sales_return_items` has no UNIQUE on `(return_id, bill_item_id)`. I found no rationale
for either in the specs, so they remain open questions.
