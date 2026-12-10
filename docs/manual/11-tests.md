# 11. The tests

The tests are how one person can change a product that hundreds of shops
depend on. Most of them were written because something went wrong once, and
their names say so in plain words ("a bill submitted twice at once posts
once"). Read a test's name as a rule, and its file as the evidence for it.

## The numbers

On 11 December 2026, `npx vitest run` from the repository root:
**337 files, 3,573 tests** (3 skipped), in about five and a half minutes on
the development PC.

| Project | Folder | Files | Environment |
|---|---|---|---|
| core | `packages/core/test` | 213 | Node |
| pos | `apps/pos/test` | 89 | jsdom, against a real migrated database |
| portal | `apps/portal/test` | 9 | Node, some over a real port |
| bench | `tools/*/test` | 21 | Node: several tills, real sockets, 30-second timeout |
| storefront | `apps/storefront/test` | 5 | Node |

Plus the Rust tests (`cargo test --workspace`: the till's modules and
`crates/shopos-net`), and `npm run typecheck`, which runs `tsc` over seven
projects: core, the app, virtual-till, synthetic-shop, support, the portal
and the storefront.

**Run everything from the repository root.** The projects, their
environments and the aliases that let a screen test use the Node driver are
in the root `vitest.config.ts`; run from inside `apps/pos` and none of it
applies.

```
npm test                                         # everything
npx vitest run packages/core/test/tax.test.ts    # one file
npx vitest run -t "posts once"                   # by name
npx vitest --project core                        # one project, watching
npm run typecheck
cargo test --workspace
```

## What the core tests are

They use real SQLite (better-sqlite3 in memory, through `node-driver.ts`),
migrated to head. No mocked database anywhere in core.

**Helpers** (`packages/core/test/`):

- `helpers.ts`: `freshDb()` gives a migrated, bootstrapped shop with an admin,
  **registered for GST and in a state** (33), because a shop collecting tax
  must be both and the fixture once was neither. `emptyDb()`,
  `makeProduct`, `makeCustomer`, and `editingSubmitted` (to step past the
  submitted-is-final trigger deliberately).
- `twoTills.ts`: two tills (`TILL_A`, `TILL_B`), `as(id, fn)` to act as one
  of them, `wire(peer, me)` for an in-process transport, `pull`.
- `monthOfTrade.ts`: a month of ordinary trade on a fixture.
- `httpShop.ts`: a shop answering over real HTTP.
- `licenceHelper.ts`: real signed licences for tests.
- `rawMigrate.ts`: migrations without the app's start-up around them.

**Kinds of core test:**

| Kind | Examples | What they hold |
|---|---|---|
| Rules | `money`, `tax`, `taxHalves`, `rounding`, `pricing`, `valuation-cache` | The arithmetic, including the cases that were once wrong |
| Services | `billing`, `returns`, `payments`, `stockCount`, `documents` | What a service writes and refuses |
| Guards | `servicePermissions`, `submittedIsFinal`, `checkThenAct`, `booksClosed`, `extraCounters` | The rules in chapter 2 |
| The books | `generalLedger`, `ledgerAppendOnly`, `zeroValueEntries`, `wastageIsALoss` | Every voucher balances and agrees with the stock ledger |
| Schema | `migrate`, `migration-files`, `migrationReplay`, `schemaParity`, `schemaDoc`, `schemaLint`, `replicaShape` | Chapter 4's three-places-agree and more |
| Sync | `sync`, `merge`, `syncInAnyOrder`, `twoClocks`, `cancelledOnTwoTills`, `aHubInTheMiddle`, `oneMainTill`, `copyOfTheShop`, `quarantine` | Chapter 5 |
| Simulations | `sim.billsPayments`, `sim.cashCounter`, `sim.credit`, `sim.documentsLifecycle`, `sim.syncEdits` | Random sequences from a seed; a failure prints its seed so it can be replayed |
| Real data | `reportsAgainstRealShop`, `taxAgainstRealShop`, `migration028Real` | Against `tools/fixtures/real-shop.db` |
| Shape | `architecture` | No cycles, no Tauri in core, `domain/` pure, file and import limits |

`tools/fixtures/real-shop.db` is a **dummy** shop's database in a realistic
shape. It was never a live shop, and tests may copy and reshape it.
`tools/synthetic-shop` makes a made-up shop with a year of trade, for what
only shows at size: query plans, totals over many rows, a long stock replay,
a merge inside the watchdog's budget.

## What the app tests are

`apps/pos/test` renders screens in jsdom with Testing Library against a real
migrated database (chapter 6, *Testing screens*). A test that needs Tauri
gives the module under test a fake for its adapter (`ReceiptPrinter`, the
update source, the device store) rather than mocking Tauri itself. Some app
tests are plain logic in `.ts` files with no window.

`architecture.test.ts` here holds the app's shape: no SQL outside the driver
files, no Tauri outside `core/`, no component declared inside another, every
search through `useSearch`, no file over 500 lines.

## The bench

`tools/virtual-till/test/`: tills with no window, each with its own SQLite
file and HTTP server, syncing over real sockets: convergence, a till offline
and back, clocks five minutes apart, a lost reply, schema skew, a third till,
counters claimed, behind a forwarder. `tools/netns-bench/` runs tills in
separate Linux network namespaces through the real Rust listener. The
release workflow adds the old-and-new pair and the soak (chapter 9).

## In CI

`.github/workflows/ci.yml` on every push: `npm ci`, typecheck, `npm test`;
`cargo test --workspace` on Linux (with the webview headers) and on Windows,
plus an unsigned Windows installer as an artefact. `release.yml` runs the
same `ci` job before it will build a release.

## Writing a test

- **Name it as the rule**, in a sentence a shopkeeper could follow:
  `it('refuses a different total, however it is asked')`. The `describe` is
  the subject: `describe('a submitted bill', …)`.
- **Use a real database** through `freshDb()`, and real services to set the
  scene. Do not insert rows by hand unless the test is about what happens
  when the data is already wrong; then say so in a comment.
- **For a bug, write the failing test first**, in the smallest layer that
  shows it. Name the seed, the shop or the date it was found in a comment if
  that helps the next person.
- **Time**: pass `now` to the service; for sync, `setClock`. Do not fake the
  process clock for sync tests (chapter 2, *The two clocks*).
- **Money and quantities** in tests: `rupees(118)` and `fromUnits(1.5)` are
  fine for literals; assert on exact integers.
- Keep a test file under the same 600 lines as source, and split by subject.

## When tests fail

- A test that fails **once and passes on a rerun** is still a finding: note
  the file and the error. On 11 December 2026 one full run failed 11 tests in
  8 files and the next run passed all of them; the one trace visible pointed
  at `schemaParity` copying the fixture database. It is on the cleanup list.
- A test that fails **after your change** is telling you about a rule you
  did not know. Read the test's comments before changing the test. Change a
  test only when the rule itself has changed, and say so in the commit.
- A failing `schemaParity`, `migration-files`, `replicaShape` or `schemaDoc`
  almost always means a step in chapter 4's checklist was missed.
