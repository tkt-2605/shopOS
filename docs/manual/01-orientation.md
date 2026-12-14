# 1. Orientation

## What ShopOS is

ShopOS is billing, stock and accounts software for Indian shops: a kirana, a
stationery shop, a supermarket. It runs on a Windows PC at the counter, keeps
the shop's data in a SQLite file on that PC, and keeps working when the
internet is down. A shop with several counters runs one copy per counter, and
the copies keep each other up to date over the shop's own network, through one
of them called the main till.

It is sold in three plans (`docs/specs/licensing-and-accounts.md`):

- **Free**: one counter, for ever.
- **Business**: several counters, bought once.
- **Cloud**: monthly, several counters while it is paid.

A licence never stops a shop taking money. The worst a lapsed licence does is
stop the *extra* counters starting new bills; the main counter goes on billing
with the whole shop's books.

ERPNext is the reference for how the accounting and stock should behave
(submitted documents are final, ledgers are append-only, stock is valued by
the ledger), but none of its code is used.

## The parts

```
packages/core/          all business logic, pure TypeScript
apps/pos/               the till: a React app inside a Tauri 2 window
apps/pos/src-tauri/     the till's Rust side: SQLite, files, printing, network
apps/portal/            the vendor's server: licences, owner accounts, health reports
apps/storefront/        a shop's online catalogue (web, and the Android app)
crates/shopos-net/      the sync networking, as a crate the test bench can run alone
tools/                  support workbench, release steps, test bench, fixtures
docs/                   this manual, the schema, the specs
deploy/portal/          the portal in Docker
mobile/storefront/      the storefront wrapped as an Android app (Capacitor)
site/                   the public website (privacy, terms)
design/                 a Python generator for the design canvas artboards
```

The two that matter most are `packages/core` and `apps/pos`.

### packages/core

Everything a shop's rules decide lives here: what a bill totals, what tax is
charged, how stock is valued, what goes into the books, who may do what, how
two tills merge their changes. It has no Tauri import and no React, so it runs
the same in the till, in the tests (Node), in the support tools and in the
portal.

Inside it:

| Folder | What it holds | Rule |
|---|---|---|
| `src/domain/` | Pure functions: pricing, tax, bill totals, money words, receipts, labels, GST returns | No database. Given the same input, the same answer |
| `src/services/` | Use cases that change data: make a bill, receive stock, take a payment, sync | Takes a `SqlDriver`, runs its own transaction, checks permission itself |
| `src/repos/` | Queries that read: reports, ledgers, histories, lists | Read only |
| `src/integrity/` | Document status, permissions, links between records, audit | Called by services |
| `src/db/` | The driver interface, the drivers, the migration runner, the typed schema | |
| `migrations/` | Numbered `.sql` files, one per schema change | Never edited once released |
| `src/api/` | What the rest of the code may import, by area | A barrel only re-exports |

Code outside core imports it by area: `@shopos/core/sales`,
`@shopos/core/books`, `@shopos/core/sync` and so on, or `@shopos/core` for
everything. The areas are foundation, sync, catalog, sales, stock, books, shop
and web (`packages/core/package.json`, `exports`).

### apps/pos

The till. `src/` is React; `src-tauri/` is Rust.

- `src/pages/`: one file per screen in the sidebar (Billing, Bills, Items,
  Stock in, Reports, Settings and the rest), with a folder of parts beside the
  bigger ones.
- `src/ui/`: shared pieces of screen: dialogs, the Get help window, the sync
  card, form controls, `styles.css`.
- `src/core/`: the app's own logic that is not a shop rule: starting up,
  printing, the sync loop, backups, updates, logging. (Not to be confused with
  `packages/core`.)
- `src-tauri/src/`: one Rust module per job: `db.rs` (the one SQLite
  connection), `printing.rs`, `backup.rs`, `restore.rs`, `sync_server.rs` and
  `sync_client.rs`, `instance.rs` (one copy at a time), `updater.rs` and so on.

## How a click becomes a saved bill

Following one action through every layer is the quickest way to see how the
parts fit:

1. The cashier presses Cash on the payment screen. The page
   (`apps/pos/src/pages/Billing.tsx` and `pages/billing/`) calls a service from
   core with the database handle it got from `useCore()`.
2. The service (`packages/core/src/services/billing.ts`) checks the user may
   bill, works out totals with the pure functions in `domain/`, and inside one
   transaction writes the bill, its lines, the payment, the stock movements
   and the balanced entries in the books (`services/ledger.ts`).
3. Every write goes through the `SqlDriver`. In the till that is
   `packages/core/src/db/tauri-driver.ts`, which sends each statement to Rust
   with `invoke('sql_execute', …)`, `invoke('sql_tx_begin', …)` and so on.
4. Rust (`src-tauri/src/db.rs`) holds the one SQLite connection behind a
   mutex. A transaction is identified by a token, so a stray statement cannot
   join someone else's transaction, and a transaction left open for 15 seconds
   is rolled back by a watchdog.
5. Triggers on every table that travels between tills note each changed row
   in `change_feed`, inside the same transaction (migration 021). The feed
   names what changed, not a copy of it; sync reads the rows themselves when
   another till asks (chapter 5).
6. The page asks Rust to print (`print.ts` → `printing.rs`), which sends ESC/POS
   bytes to the receipt printer.

In the tests, step 3 uses `node-driver.ts` (better-sqlite3) instead, and steps
1 to 5 are otherwise identical. That is why most behaviour is tested without
a window.

## Rules you will meet on the first day

Chapter 2 covers each one properly. In short:

- Money is whole paise in an integer (`Money`). Quantities are integers scaled
  by 10,000 (`QTY_SCALE`). Tax rates are basis points. Never a float.
- A business day comes from `businessDate()`, never from
  `toISOString().slice(0, 10)`, which is UTC and files a 00:30 bill under
  yesterday.
- Documents are draft (0), submitted (1) or cancelled (2). A submitted
  document is never edited; it is cancelled and replaced.
- Every submitted document posts balanced entries to `gl_entries` in its own
  transaction. Ledgers are append-only.
- The webview makes no network calls. Anything that talks to the network is
  in Rust.
- No rounded corners in the till.

## Where a shop's data lives

On a shop's PC, everything is under `%APPDATA%\com.shopos.pos\`:

- `shop.db`: the database (with `shop.db-wal` beside it while running)
- `backups\`: daily backups, and the copies taken before each update
- logs, the fault record and the device's own settings

A dev till keeps the same files under `com.shopos.pos.tillN`. A second
company on the same PC is a second folder under `shops\`, never a column in
the same database (`src-tauri/src/paths.rs` explains why).

## Setting up to work on it

You need:

- **Node 22** (CI uses 22; this machine has 22.16).
- **Rust stable** with the MSVC build tools, for the till.
- **WebView2**, which Windows 10 and 11 already have.
- **Git**, and access to the private repository.

Then, from the repository root:

```
npm install
npm test             # every project: core, the app, the portal, the bench
npm run typecheck    # all seven tsconfig projects
```

`npm test` runs Vitest with five projects (`vitest.config.ts`):

| Project | What | Environment |
|---|---|---|
| core | `packages/core/test` | Node |
| pos | `apps/pos/test`: screens rendered against a real migrated database | jsdom |
| portal | `apps/portal/test` | Node, real port |
| bench | `tools/*/test`: several tills syncing in one process | Node |
| storefront | `apps/storefront/test` | Node |

Run tests from the repository root, never from inside `apps/pos`: the
project setup and its aliases live in the root config. One file:
`npx vitest run apps/pos/test/getHelp.test.tsx`. One test by name: add
`-t "part of its name"`.

Rust tests: `cargo test --workspace` from the root (the workspace is the
till and `crates/shopos-net`).

## Running the till

Two ways.

**While changing screens:** `npm run tauri:dev` from `apps/pos`. Vite serves
the React app on port 1420 with hot reload, and Tauri opens it in a window
with the Rust side built in debug.

**As a real shop would run it, several counters at once:** the dev tills.

```
cd apps/pos
node src-tauri/build-tills.mjs 1 2 3     # or npm run till:build -- 1 2 3
```

This makes one release build and copies it to `tills\till-1`, `till-2` and
so on under Cargo's target folder (here `D:\shopos-build\target\tills`). Each
copy reads its number from its folder at start-up (`src-tauri/src/dev_till.rs`)
and keeps its own data in `%APPDATA%\com.shopos.pos.tillN`, so the copies
behave like separate PCs. A till that is running is skipped rather than
overwritten.

Till 1 is the main till of the dev shop. Open it first after a rebuild.

## What a build carries

Some values are baked into the till when it is built, so a shop never types
them (`src-tauri/build.rs`): the support phone and WhatsApp number, the portal
address, the vendor's public key for support data, and where report mail is
copied. They come from `apps/pos/src-tauri/.env` on this machine (git-ignored;
`.env.example` lists them) or from the repository settings in a CI release.
A build without them still works and says plainly what is missing.

The updater's public key and feed address are added only by the release
workflow, so a local build never updates itself from GitHub.

## Releases, in one paragraph

A version is `apps/pos/package.json`'s `version`. Pushing a tag `vX.Y.Z` from
`phase-2-foundations` runs `.github/workflows/release.yml`: the full tests,
the old-and-new tills test against the last release, a soak, then a signed
installer and `latest.json` as a draft on the public
`tkt-2605/shopos-releases`. Nothing reaches a shop until someone presses
Publish, and `tools/release.ts target` decides which shops are offered it.
Chapter 9 has the whole procedure, including the preflight on a shop's
backup.

## The tools folder

| Tool | Use |
|---|---|
| `tools/support/support.ts` | Look at a shop's backup from the vendor's desk: `check`, `timeline`, `diff`, `preflight` |
| `tools/support/open.ts` | Open a sealed backup (`.sod`) a till mailed, with the vendor key |
| `tools/support/keygen.ts` | Make the vendor's support keys |
| `tools/release.ts` | The release steps: `check`, `config`, `manifest`, `target`, `hotfix` |
| `tools/release-pair.mjs` | Run an old released till and this build side by side and check they sync |
| `tools/virtual-till/` | Tills without a window, for the sync bench and soak tests |
| `tools/synthetic-shop/` | A made-up shop with a year of trade, for tests that need size |
| `tools/dump-schema.ts` | Regenerates `docs/schema.md` (`npm run schema:doc`) |
| `tools/fixtures/real-shop.db` | A dummy shop's database used by many tests (never a real shop) |
| `tools/netns-bench/` | Shell scripts for the Linux network-namespace sync bench |
| `tools/behind.cjs` | How far apart the dev tills on this PC are, read from their databases |
| `tools/pull-shop-db.mjs` | Fetch a copy of a shop's database for support (`npm run pull-shop-db`) |
| `tools/windows/` | `setup-ports.ps1`: firewall ports, and till 1 at Windows start-up |

## The root folder, file by file

What git holds at the top:

| File or folder | What it is |
|---|---|
| `package.json` | The npm workspace (`packages/*`, `apps/*`, `tools/*`) and the root commands: `test`, `typecheck`, `schema:doc`, `portal`, `release-pair` |
| `vitest.config.ts` | The five test projects |
| `tsconfig.base.json` | Compiler settings every project extends |
| `Cargo.toml`, `Cargo.lock` | The Rust workspace: the till and `crates/shopos-net` |
| `release-holds.json` | Versions held back from shops; read by `tools/release.ts` |
| `.github/workflows/` | `ci.yml`, `release.yml`, the nightly soak and the Layer 2 bench |
| `docker/bench/` | The container Layer 2 of the sync bench runs in |
| `.gitattributes`, `.gitignore` | Line endings; what stays off git |
| `CLAUDE.md`, `README.md` | The rules in a page; a pointer to this manual |

What is only on this PC (git-ignored), and whether it can go:

| Path | What it is | Safe to delete? |
|---|---|---|
| `node_modules/`, `*/node_modules/` | Installed packages | Yes; `npm install` puts them back |
| `apps/pos/dist/`, `apps/storefront/dist/`, `packages/core/dist/` | Build output | Yes; the next build remakes them |
| `apps/pos/sourcemaps/` | Source maps kept from builds, to read a shop's crash trace | Keep |
| `apps/pos/src-tauri/.env`, `apps/pos/.env.development` | Values baked into a build (see above) | Keep |
| `deploy/portal/portal.env` | The portal's secrets, including the licence signing key | Keep; never commit |
| `tools/fixtures/real-shop.db` | The test shop many tests open | Keep |
| `.cargo/config.toml` | Sends Rust builds to `D:\shopos-build\target` | Keep |
| `.release-pair/` | Old releases' core, unpacked by `tools/release-pair.mjs` | Yes; it unpacks again when run |
| `design/__pycache__/` | Python's cache | Yes |
| `docs/specs.zip` | The owner's own archive of the specs | Keep; never commit |
| `mobile/storefront/android/keystore.properties` | The Android release key's password | Keep; never commit |

The Rust build itself is not here: `.cargo/config.toml` moves it to
`D:\shopos-build\target`, which is also where the dev tills live.

## Branches

- `phase-2-foundations`: where releases are tagged from.
- `main`: last moved on 28 Sep 2026 and 244 commits behind; not used for releases.
- Work that should not ride into the next release sits on its own branch
  until it is merged.

## What to read next

Chapter 2, the rules, before changing anything that touches money, stock or
the books. Then the chapter for the area you are working in.
