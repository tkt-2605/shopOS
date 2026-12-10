# Cleanup list

Found while writing the manual. Nothing here is fixed in passing: each item
is its own commit, with the full tests run, after the manual is written.

Items marked **owner** change what a shop sees or touch money, books, sync
or migrations, so they wait for the owner's yes.

## Words that are out of date

1. **The top-level `README.md`** describes an old layout and says "192 tests".
   Replace it with a short pointer to `docs/manual/` and `CLAUDE.md`.
2. **`packages/core/src/domain/ledger.ts`, header comment** says the chart of
   accounts is "in code rather than in a table". Since migration 089 the
   accounts are rows in `accounts`, with `ACCOUNTS` as the built-in ones.
3. **`CLAUDE.md`** names `ledger/vouchers.ts`; the file is
   `packages/core/src/services/ledger/vouchers.ts`.

3a. **`apps/pos/src-tauri/src/portal_out.rs`, header** says reports are
   retried "like mail and Telegram" and that `outbox/` holds "a mail or a
   Telegram message". Telegram went on 19 Oct; the outbox holds mail and
   invoices (`report_out.rs` still drops old Telegram items, which is right).

3b. **`CLAUDE.md`** says `npm run typecheck` "covers all five"; it runs `tsc`
   over seven projects (core, the app, virtual-till, synthetic-shop, support,
   the portal, the storefront). It also says "2,300+ tests"; on 11 Dec there
   were 3,573.
3c. **`packages/core/src/services/accounts.ts`** has `addAccount` and
   `saveAccount` but no screen calls them, so a shop cannot yet add its own
   bank or expense account. Not a cleanup: a gap to put on the roadmap.

## Guards worth adding (tests only, no behaviour change)

4. **No test stops `toISOString().slice(0, 10)`** from appearing in source.
   Add a scan to `architecture.test.ts` over `packages/core/src` and
   `apps/pos/src`. (`tools/synthetic-shop/src/build.ts` uses it for made-up
   data; leave tools out of the scan, or mark that line.)

5. **No test holds "no rounded corners"** in the till. `styles.css` sets
   `--radius` and `--radius-sm` to 0 and the rules use them, but nothing stops
   a literal `border-radius: 4px` arriving. Add a scan of
   `apps/pos/src/ui/styles.css` and inline styles to the app's architecture
   test.

## Tests

7. **A full run failed 11 tests in 8 files once** on 11 Dec and passed
   completely on the next run. The one trace visible was in
   `schemaParity.test.ts`, copying `tools/fixtures/real-shop.db` to
   `real-shop.db.parity.tmp`. Likely two test files touching the same fixture
   at once on Windows. Find which files, and give each its own copy.

## Behaviour (owner)

6. **`parseQty` throws on a very large number** instead of returning `null`
   (`packages/core/src/quantity.ts`). A 13-digit barcode scanned into a
   quantity box gives `RangeError: qty out of safe range`, which is the error
   in KS Supermarket's health report of 10 Dec. The likely fix: return `null`
   when the scaled value is not a safe integer, as `parseMoney` already does,
   and read the digits rather than going through a float. Confirm first by
   finding which screen KS hit it on.
