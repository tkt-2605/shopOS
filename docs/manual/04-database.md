# 4. The database and migrations

A shop's whole business is one SQLite file. This chapter is how that file
is opened, how code reads and writes it, and how its shape changes from one
release to the next without losing anything, on tills that are not all
updated at the same moment.

`docs/schema.md` lists every table and column and is generated from the
migrations, so it is always current. Read it before guessing at a column.

## The file and the connection

On a shop's PC the file is `%APPDATA%\com.shopos.pos\shop.db` (chapter 1).
The till opens **one** connection to it, in Rust (`apps/pos/src-tauri/src/db.rs`,
chapter 7), with:

- `journal_mode = WAL`, so reads do not wait for writes;
- `synchronous = FULL`, not NORMAL: under WAL, NORMAL can lose the last
  committed transactions in a power cut, and a till's last transaction is a
  bill a customer has walked away with. A Rust test asserts it;
- `foreign_keys = ON`.

Every table is `STRICT`, so SQLite refuses a value of the wrong type rather
than storing it: a float in a money column is an error, not a rounding.

## Drivers

Core never touches SQLite directly. It talks to a `SqlDriver`
(`packages/core/src/db/driver.ts`): `query`, `get`, `queryValues`,
`execute` and `transaction`. There are three:

| Driver | Where | Notes |
|---|---|---|
| `tauri-driver.ts` | The till | Each call is an `invoke` into Rust. A transaction is held by a token across calls, and a watchdog rolls it back after its budget (15 s by default; a merge asks for longer with `budgetMs`) |
| `node-driver.ts` | Tests and tools | better-sqlite3 in the same process. No watchdog |
| `libsql-driver.ts` | A headless till with no counter (planned cloud main) | libSQL over the network. Every statement is a round trip, so a loop of four hundred queries that is a blink on the counter is a minute here |

A transaction is always `db.transaction(async (tx) => …)`, and everything
inside uses `tx`. A nested `transaction` joins the outer one.

## Reading and writing: the typed builder

Queries are typed, written with Drizzle over a schema declared by hand:

```ts
import { q, schema } from '../db/q.js'

const [row] = await q(tx)
  .select({ id: schema.bills.id, total: schema.bills.grandTotal })
  .from(schema.bills)
  .where(eq(schema.bills.docNo, docNo))
```

- `src/db/schema.ts` is the database's shape as Drizzle sees it. It was
  pulled once from a real database and has been **edited by hand** ever
  since, in the same commit as each migration. `drizzle-kit` is not a
  dependency and is never run: the numbered migrations are the only thing
  allowed to change a shop's schema, and a tool that writes DDL from a
  TypeScript file would be a second source of truth pointed at a till.
- Money and quantity columns are declared with `money` and `qtyCol`
  (`src/db/columns.ts`), so a row comes back already typed as `Money` or `Qty`.
  These are casts, not checks: a bad number already in a shop's file must not
  make a screen fail to open. The place to refuse a bad number is where it is
  made.
- `q(driver)` (`src/db/q.ts`) builds the Drizzle handle from whatever driver
  it is given, one per transaction. **Drizzle never owns a transaction.**
  There is no `q(db).transaction(...)`, because Drizzle's own would send a
  bare `BEGIN` outside the Rust token, where the watchdog cannot see it.
- Rows come back positionally (`queryValues`), because the Rust side builds
  rows as a JSON map that sorts its keys, and Drizzle must not trust the
  order of an object's keys.

Hand-written SQL is still allowed where the builder cannot say it: a window
function, a correlated subquery, a table named at run time. Mark it with a
comment that starts `// raw:` and says why. There are many examples; search
for `raw:`.

`schemaParity.test.ts` migrates a database to head and compares every table,
column (name, type, nullability, default, key) and foreign key against
`schema.ts`. A migration that lands without its edit to `schema.ts` fails.

## Migrations

### What they are

`packages/core/migrations/` holds one `.sql` file per schema change,
numbered from `001_initial.sql` with no gaps. The names describe what changed
in words (`059_a_submitted_document_is_final.sql`,
`095_ways_to_pay_as_rows.sql`). Each file starts with a comment that says
what it does, why, and whether it is additive or breaking. Those comments are
the history of the schema; read the one for any table you are about to
change.

A database records the last migration it ran in `PRAGMA user_version`.

### How they run

At start-up (`apps/pos/src/core/CoreProvider.tsx`) the till:

1. Checks the build is not older than its own code (`staleBuild`, below).
2. If any migration is about to run on a database with data in it, takes a
   copy first (`Backup.needsSchemaCopy`, `takeUpgradeCopy`): an upgrade is
   the one thing this program does to a shop's data that cannot be undone.
   If the copy fails it is reported and the migrations run anyway; warn,
   never block.
3. Runs `migrate(db, MIGRATIONS, onApplied)` (`src/db/migrate.ts`), logging
   each migration as it commits, so a failed upgrade says how far it got.
4. Checks the migrations already run have not been edited since
   (`checkMigrationSums`, below).
5. Goes on: device settings, a restore being settled, first-run setup, the
   upgrade pass.

`migrate` itself:

- refuses a database **newer** than this build (`SchemaTooNewError`), for
  example a backup restored from a newer install onto an older one, because
  running against a schema it does not know gives silent wrong answers;
- refuses a database that has ShopOS tables but `user_version` 0
  (`SchemaUnversionedError`), because guessing which migrations it has had
  would replay `ALTER TABLE`s on columns that may already exist;
- runs each pending migration in its **own transaction**, setting
  `user_version` inside it, so a migration either fully happens or does not;
- splits the file into statements itself, keeping `CREATE TRIGGER … END;`
  bodies whole.

### Rebuilding a table other tables point at

SQLite cannot change a `CHECK` or add a foreign key in place. The table has
to be rebuilt: create a new one, copy the rows, drop the old, rename. With
foreign keys on, dropping the old table **deletes the rows of every
`ON DELETE CASCADE` child**: rebuilding `bills` that way would silently empty
`bill_payments`. This was proven on 9 December, before the first such rebuild
was written.

So a migration that rebuilds a parent table starts with this exact line:

```sql
-- shopos: rebuilds a parent table
```

and `migrate` then runs it the way SQLite's own documentation says: foreign
keys off for the connection, everything in one transaction,
`legacy_alter_table` on so other tables' triggers are left alone, and
`PRAGMA foreign_key_check` before commit. A single dangling link throws
`RebuildBrokeLinksError` and nothing is kept. Migration 095 is the model to
copy: each `CREATE` is the table as it stood with only the intended change,
and every index and trigger is put back word for word.

### A released migration is never edited

Two shops at the same `user_version` must have the same schema. Editing a
shipped migration breaks that, which is the drift the system ShopOS replaced
died of. To change something a released migration did, add a new migration.

Since 084 each till keeps a SHA-256 of every migration's statements
(`migration_sums`) the first time it runs, and `checkMigrationSums` reports
any that changed afterwards. Comments and line endings are left out of the
sum, so rewording a comment is safe; changing a statement is reported in the
log. It never stops the till.

### Three places that must agree

A migration is in three places, and each is checked against the others:

1. **The file** in `packages/core/migrations/`.
2. **The list** `MIGRATION_FILES` in `src/db/migrationKinds.ts`: version,
   file name, and `'additive'` or `'breaking'`. It is a plain array so the
   webview, the tests and the sync code can all import it.
3. **`EXPECTED_SCHEMA_VERSION`** in `src/db/schemaVersion.ts`, raised to the
   new number.

`migration-files.test.ts` fails if the folder and the list disagree or the
numbers have a gap; `src/db/migrations.ts` throws at load if the list does
not end at `EXPECTED_SCHEMA_VERSION`.

The app loads the `.sql` files with Vite's `import.meta.glob`
(`apps/pos/src/core/migrations.ts`), which is resolved when the bundle is
built. In `tauri:dev`, adding a migration while the app runs leaves the old
set in the bundle while the TypeScript hot-reloads and starts asking for
new columns. `staleBuild()` compares the two at start and says plainly to
restart, rather than letting reports fail with "no such column".

### Additive or breaking

This word decides whether two tills on either side of the migration can
still sync, so it is the most important decision in a migration. The whole
argument is at the top of `migrationKinds.ts`; in short:

- **Additive**: every row an older build wrote is still readable and
  writable by it. A new table, index or trigger; a column added nullable or
  with a default; a row inserted or corrected.
- **Breaking**: anything else. A rename, a drop, a stricter `CHECK`, a table
  rebuilt into a new shape. Also:
  - **a defaulted column whose default would be a lie** about a row an older
    till passes on. An older till cannot send a column it does not have, so
    the row arrives without it and is stored with the default. Migration 035
    added `direction` to `payment_entries` with default `'in'`: a refund
    relayed by an older till would have been stored as a receipt. It only adds
    a column and is breaking.
  - **a column that carries a rule an older till would not follow**, one that
    changes what a till bills, prices, taxes or allows. Migration 068 (an
    item priced at the counter) is the example: the row reached an older till
    intact and that till billed it at nothing.

When in doubt, it is breaking. Calling a breaking migration additive lets two
tills corrupt each other's books quietly; calling an additive one breaking
only means somebody updates the other till.

`MIN_PEER_SCHEMA_VERSION` is derived from the list: it is the last breaking
migration. A till below it is refused at the sync handshake before a row
moves, and its screen says to update. This is why release notes say to
update every till the same day, main first, when a release carries a
breaking migration. At the time of writing the last breaking migration is
097, so a till must be at schema 97 to sync with this build.

`migration-files.test.ts` also checks that any migration whose SQL drops or
renames something is classified breaking, and that every defaulted column an
additive migration adds to a replicated table has a written reason in
`REVIEWED_DEFAULTS` saying why the default is true of every row.

Columns retired but not yet removed (dropping one needs a rebuild, which is
breaking) are listed in `DROP_AT_NEXT_REBUILD`, to be taken out the next time
their table is rebuilt anyway.

## What a replicated table carries

Most tables travel between tills. A table that does has, by convention:

| Column or trigger | Purpose |
|---|---|
| `id TEXT PRIMARY KEY` | A UUIDv7 from `newId()` (or, for seeded rows, a fixed key) |
| `created_at`, `updated_at` | ISO timestamps in UTC |
| `rev INTEGER NOT NULL DEFAULT 1` | The row's revision, raised on every local edit |
| `origin_id TEXT` | Which till the current version came from |
| `bump_rev_<table>` trigger | Raises `rev` on an update that did not set it |
| `feed_<table>_ins`, `_upd`, `_del` triggers | Note the row in `change_feed` (migration 021) |

Every one of those triggers has `WHEN (SELECT applying FROM sync_state WHERE
id = 1) = 0`. While a merge is applying another till's rows it sets
`applying` to 1, so rows arriving from elsewhere are not fed back out as
news and do not bump their revisions. Copy the triggers from a recent
migration (095 is a good one) rather than writing them fresh.

A table's **lines** (`bill_items` under `bills`) do not travel on their own.
Their triggers feed the *parent* row instead, so a bill travels whole with
its items, payments and fulfilments.

Which tables travel, in which order, and which are lines of which, is
written once, in `REPLICATED` (`packages/core/src/domain/replicaShape.ts`).
The order is the order rows are applied in and must put every table after
the tables it points at. The first time two real tills were synced, a
`users` row arrived before its `roles` row and failed every sync
identically. Tables that deliberately stay on one till are in
`NOT_REPLICATED`, each with its reason: `product_stock` (a cache each till
derives), `doc_sequences` (taking another till's counter would hand out its
numbers), `audit_log`, `change_feed`, the `sync_*` tables,
`migration_sums` and a few more.

`replicaShape.test.ts` checks this list against the feed triggers actually
in the database, so a new table that is neither listed nor excused fails the
tests rather than silently not syncing. `schema.md` shows the decision for
every table ("Syncs", "Stays on this till", "Syncs inside bills").

## Adding a migration: the checklist

All in the same commit:

1. **The file**: `packages/core/migrations/NNN_what_it_does.sql`, the next
   number. A header comment: what, why, and "Additive" or "Breaking" with the
   reason.
2. If it rebuilds a table other tables point at, the first line is
   `-- shopos: rebuilds a parent table`, and every index and trigger is put
   back.
3. A new replicated table gets `rev`, `origin_id`, `created_at`,
   `updated_at`, and the `bump_rev_` and three `feed_` triggers. Add it to
   `REPLICATED` in dependency order, or to `NOT_REPLICATED` with a reason.
4. A new document table gets a `docstatus` and its `_submitted_is_final`
   trigger, goes into `DOCUMENT_TABLES`, and its frozen columns into `FROZEN`
   (chapter 2).
5. A new column existing rows should not read as zero or null gets a
   **backfill** in the same file.
6. **`MIGRATION_FILES`** in `migrationKinds.ts`: the line, with
   `'additive'` or `'breaking'` and a comment if the choice needs one. Any
   defaulted column on a replicated table in an additive migration gets an
   entry in `REVIEWED_DEFAULTS`.
7. **`EXPECTED_SCHEMA_VERSION`** raised.
8. **`schema.ts`** edited by hand to match.
9. **`npm run schema:doc`** to regenerate `docs/schema.md`.
10. `npm test` and `npm run typecheck`.

The tests that will tell you what you missed: `migration-files`,
`schemaParity`, `schemaDoc`, `replicaShape`, `migrate`, `migrationReplay`
(runs every migration one at a time and checks the database is sound after
each), `submittedIsFinal`, `schemaLint` (an index behind every foreign key,
no redundant index, `integrity_check` and `foreign_key_check`).

Then think about the shops: a breaking migration means every till in a shop
must update the same day, and the release notes must say so (chapter 9).
Test it against a copy of a real shop's backup with `support.ts preflight`
before release.
