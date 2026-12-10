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

## Guards worth adding (tests only, no behaviour change)

4. **No test stops `toISOString().slice(0, 10)`** from appearing in source.
   Add a scan to `architecture.test.ts` over `packages/core/src` and
   `apps/pos/src`. (`tools/synthetic-shop/src/build.ts` uses it for made-up
   data; leave tools out of the scan, or mark that line.)

## Behaviour (owner)

5. **`parseQty` throws on a very large number** instead of returning `null`
   (`packages/core/src/quantity.ts`). A 13-digit barcode scanned into a
   quantity box gives `RangeError: qty out of safe range`, which is the error
   in KS Supermarket's health report of 10 Dec. The likely fix: return `null`
   when the scaled value is not a safe integer, as `parseMoney` already does,
   and read the digits rather than going through a float. Confirm first by
   finding which screen KS hit it on.
