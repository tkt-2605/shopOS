# 7. The Rust side

`apps/pos/src-tauri/` is the part of the till that touches the machine: the
database file, the disk, the printer, the network, Windows itself. The
webview cannot do any of these (chapter 2, *Offline first*), so it asks Rust
with `invoke('command', args)`.

The rule for what goes in Rust is narrow: **Rust does what only the machine
can do, and decides as little as possible.** Which backup to keep, what a
receipt says, what a sync request means: all decided in TypeScript, where it
is tested once. Rust copies the file, sends the bytes, opens the socket.

About 40 modules, one job each, in `src/`. Most open with a comment that says
what went wrong before they existed; read it before changing one.

## Building and running

- `src/main.rs` declares per-monitor DPI awareness (without it the UI draws
  oversized on any scaled laptop) and calls `lib.rs`.
- `src/lib.rs` is `setup()`: it opens the database, takes the single-instance
  lock, starts logging, registers every command in one
  `tauri::generate_handler![…]`, and handles a clean shutdown.
- `build.rs` bakes the build's values in from `src-tauri/.env` or CI settings
  (chapter 1, *What a build carries*), and reruns when `package.json`
  changes so the exe carries the right version.
- `tauri.conf.json` is the app's config, including its Content Security
  Policy. `tauri.demo.json` and `tauri.till1.json` to `till4.json` are the
  same binary under other identifiers and data folders.
- `capabilities/main.json` lists the Tauri permissions the window has.
- `build-tills.mjs` makes the dev tills (chapter 1).

Release builds set `windows_subsystem = "windows"`, so there is **no
console**. Anything that goes wrong before the window exists has no witness
except the log. That fact shaped `db.rs`, `startup_status` and `log.rs`.

Tests: `cargo test --workspace` from the repository root. Most modules have a
`#[cfg(test)]` block at the bottom.

## The database: db.rs

One `rusqlite` connection behind a mutex, opened with WAL,
`synchronous = FULL` and foreign keys on (chapter 4). The commands:

| Command | Use |
|---|---|
| `sql_query`, `sql_query_values`, `sql_execute` | A statement outside a transaction |
| `sql_tx_begin` | Opens a transaction and returns a **token**, with a budget |
| `sql_tx_query`, `sql_tx_query_values`, `sql_tx_execute` | A statement inside the transaction named by the token |
| `sql_tx_end` | Commit or roll back |
| `sql_abandon_tx` | Rolls back whatever is open; called at start-up after a reload mid-save |
| `startup_status` | Whether the database opened, and if not, which of three reasons |

**Why tokens.** A transaction is held open across several IPC calls. A stray
statement from another part of the webview must not be able to join it, so
each call names the transaction it belongs to, and a statement without the
token is refused while one is open. Reads are allowed during a transaction
(a merge can hold the connection for a minute and a counter still needs to
look things up).

**The watchdog.** A JavaScript exception between begin and end would leave
the connection held for ever and freeze the till. The TypeScript driver ends
transactions in a `finally`, and a watchdog rolls back any transaction left
open past its budget. The budget is per transaction: 15 seconds for a bill,
90 for a merge (which asks for it), and never more than five minutes whatever
is asked, because a caller asking for an hour has switched the watchdog off.
A rolled-back bill is recoverable; a till that stops responding on a Saturday
evening is not.

**A database that will not open** no longer stops the app. `setup()` used to
end in `Db::open(..)?`, so a bad file meant no window, no console and no log:
an icon that did nothing. Now the failure is kept and `startup_status`
reports it, so the app can start and offer Restore. It tells apart three
cases from SQLite's own error codes, because they want opposite advice. A
schema that is too new is left to the webview, which holds the expected
version; copying that constant into Rust would make a second source of truth.

## Where files live: paths.rs, device.rs, instance.rs

- `paths.rs`: the data folder (`%APPDATA%\com.shopos.pos`, or `…tillN` for a
  dev till), named shops under `shops\` for a second company, and **what a
  file from the webview may be called**. One validator for backup and restore,
  because two copies is how one ends up accepting `shop.db-wal`. A second
  company is a second database file, never a `company_id` column: every
  unique constraint in the schema would otherwise become a cross-company
  collision.
- `device.rs`: this machine's identity and settings in `device.json`,
  **beside** the database and never in it. The database is backed up, copied
  and restored onto other machines; an identity inside it would be cloned by
  each of those. A database restored onto a new PC takes that PC's identity,
  which is the truth.
- `secret.rs`: the shop's mail password, sealed with Windows DPAPI to this
  Windows user. A `device.json` copied to another PC carries a secret that will
  not open there, and the shop types it again.
- `instance.rs`: one copy of ShopOS per data folder, held by a file opened
  with no sharing. Windows releases it however the process ends, so a crash
  leaves no stale lock. It waits briefly before refusing, because a restart
  (after a restore or an update) briefly overlaps old and new. A second copy
  then asks the first to show its window, and if the first does not answer it
  offers to end the stuck one.
- `dev_till.rs`: which dev till this copy is, read from its folder name.
- `files.rs`: writing a file so it is either all there or not there at all.

## Backup and restore

- `backup.rs`: takes a backup with `VACUUM INTO` and manages the files.
  **Which** to take and which to delete is decided in core
  (`services/backup.ts`); this only does what it is told, and refuses names
  that are not backup files in the backups folder.
- `archive.rs`: the `.zip` backup, carrying the database and the attachments.
- `hook.rs`: the command a shop runs after each backup (rclone, robocopy). It
  is what the owner typed in Settings, and the screen says so.
- `restore.rs`: putting a backup back. On Windows a live database cannot be
  replaced while anything holds it, and under WAL it is three files. So the
  backup is **staged** beside the database with a marker, the app restarts,
  and the swap happens in `setup()` before the database is opened. The marker
  is written last and deleting it is the commit, so a power cut either leaves
  the old database untouched or finishes the job on the next start. It also
  refuses a file with none of ShopOS's own tables.
- `shop_copy.rs`: the main's copy of the shop for a joining till (chapter 5),
  sent in chunks that never pass through the webview.
- `vendor_backup.rs`: every shop's nightly backup, sealed to the vendor's
  public key and mailed to the vendor, so a backup is never only on the
  shop's own computer. `tools/support/open.ts` opens it with the private key.

## Printing and documents

- `printing.rs`: thermal receipts go to the Windows spooler as **RAW**
  bytes, so the driver does not reinterpret ESC/POS commands as text.
- `pdf.rs`: a small PDF writer for plain statements.
- `invoice_mail.rs`: a bill emailed as the shop's A4 invoice. The HTML the
  till already prints is turned into a PDF by Microsoft Edge in headless mode,
  because `pdf.rs` cannot draw a rupee sign or Tamil, and every Windows 10 and
  11 machine has Edge.
- `exports.rs`: a report written to a file for the shop's accountant.
- `attachments.rs`: the bytes behind attachments, named by their hash.

## Talking to the outside

The webview decides **what** is sent; Rust reads **where** it goes from this
machine's own settings, never from the request. A script in the webview can
choose what a report says but not who receives it.

- `report_out.rs`: reports out of the building with no server of ours in the
  middle: into a zip, into the backup folder (often a Google Drive or OneDrive
  folder), and by email. The app has no TLS stack, so mail goes through
  Windows' own .NET `SmtpClient` via PowerShell. An **outbox** folder holds
  each message until the mail server takes it, because a shop's line is poor.
- `health.rs`: the daily health report to the vendor. It carries **no
  customer, no amount of money and no credential**: records are counted, never
  read; settings by key and length, never value; password hashes and sync
  secrets are never selected.
- `portal_out.rs`: the same health figures as JSON to the vendor's portal,
  queued and retried in its own folder. The portal answers the first report
  with a key the till keeps.
- `faults.rs`: how each run ended and every error grouped by kind, sent as
  `faults.json`. It is what tells the vendor "this till crashed twice since
  0.9.0" before the shop rings.
- `log.rs`: the log file. **It never stops the till**: every failure in it is
  swallowed, because a full disk is not a reason to refuse a customer.
- `diagnostics.rs`: one zip a shopkeeper can send on WhatsApp, with the device
  settings redacted.
- `support.rs`: the support phone, WhatsApp link and AnyDesk download.
- `support_data.rs`: the shop's database sent to support when the owner
  says so, after retyping their password. Always from a copy, with password
  hashes, sync secrets and the recovery hash taken out (and customer details,
  if the owner chooses), then sealed to the vendor's public key. The portal
  holds only ciphertext and deletes it after thirty days.

## Sync and the storefront

- `sync_server.rs`, `sync_client.rs`, `discovery.rs`: the app's commands
  around `crates/shopos-net` (chapter 5). The server hands each request to
  the webview and waits for its answer; nothing listens until a shop pairs.
- `ports.rs`: which program holds a port, for a message a person can act on.
- `web_server.rs`: the storefront's door, on loopback only, reached through
  Cloudflare's tunnel. Requests go to the webview (`core/webHost.ts`), except
  photos, served straight from the attachments folder.
- `tunnel.rs`: keeps `cloudflared` running while this till answers the
  storefront, so a PC restarted overnight is back online on its own. It
  uses `config-shopos.yml`, never the bare `config.yml`.
- `cloud.rs`: uploads the storefront's public data (items, status, photos)
  to Cloudflare KV, so the shop's page works while the till is off. The token
  is read at run time from `%USERPROFILE%\.shopos\cloudflare.env`, never built
  into the exe.

## Updates and the rest

- `updater.rs`: whether this build has an update feed. Only release builds
  do, and only the real app's identifier updates; a dev till must never
  install the production app over itself.
- `version.rs`: what is actually running.
- `autostart.rs`: starting with Windows, one entry per till identifier.
- `ids.rs`: random ids for Rust's own use.

## Adding a command

1. Write it in the module it belongs to, as
   `#[tauri::command] pub fn name(...) -> Result<T, String>`. Return an
   error string a person can read; it ends up on a screen.
2. Register it in `lib.rs`'s `generate_handler!`.
3. Call it only from `apps/pos/src/core/` (the app's architecture test
   refuses a Tauri import anywhere else), through a small function with a
   TypeScript type, and give the tests a fake of that function.
4. If it takes a path or a name from the webview, validate it against
   `paths.rs`. If it sends anything anywhere, read the destination from the
   device settings, not the arguments.
5. Add a Rust test for anything with logic in it, and run
   `cargo test --workspace`.
