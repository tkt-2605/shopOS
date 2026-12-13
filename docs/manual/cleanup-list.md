# Cleanup list

Found while writing the manual. Nothing here is fixed in passing: each item
is its own commit, with the full tests run.

Items marked **owner** change what a shop sees or touch money, books, sync
or migrations, so they wait for the owner's yes.

## Done (13 Dec 2026, branch manual-and-cleanup)

| Item | What | Commit |
|---|---|---|
| 1 | Top-level `README.md` points to the manual | 671bba9 |
| 2 | `domain/ledger.ts` header: accounts are rows since 089 | e39de4e |
| 3, 3b | `CLAUDE.md`: voucher builders via `voucherKind`; typecheck covers seven projects; 3,500+ tests | ea7ccda |
| 3a | `portal_out.rs` header no longer mentions Telegram | aef05f5 |
| 4 | Guard: no business day cut from the UTC string, in core or the till | 1bdd43f |
| 5 | Guard: the till stays square (the cropper's storefront preview excepted) | 522c8e4 |
| 7 | `schemaParity` copies the fixture into its own temp folder | c7dd55a |

Item 7's cause was not reproduced: four full runs since have all passed.
The fixed-name copy was the one trace seen and a real hazard, so it is
fixed; if a full run fails again, keep its whole output.

## Still open

3c. **`packages/core/src/services/accounts.ts`** has `addAccount` and
   `saveAccount` but no screen calls them, so a shop cannot yet add its own
   bank or expense account. Not a cleanup: a gap to put on the roadmap.

8. **`apps/portal/src/health/digest.ts`** still caps the digest at
   `TELEGRAM_MAX` and its comments speak of Telegram, though the digest has
   gone by mail since 19 Oct. Rename the limit and check whether mail needs
   a cap at all. Portal code: changes the digest only if the cap changes.

## Behaviour (owner)

6. **`parseQty` throws on a very large number** instead of returning `null`
   (`packages/core/src/quantity.ts`). A 13-digit barcode scanned into a
   quantity box gives `RangeError: qty out of safe range`, which is the error
   in KS Supermarket's health report of 10 Dec. The likely fix: return `null`
   when the scaled value is not a safe integer, as `parseMoney` already does,
   and read the digits rather than going through a float. Confirm first by
   finding which screen KS hit it on.
