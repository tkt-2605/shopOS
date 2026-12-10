# 6. The till app

`apps/pos/src` is the React app a cashier sees. It decides as little as
possible: the shop's rules are in core (chapters 2 and 3), the machine's work
is in Rust (chapter 7), and this layer is the screens and the glue between
them. Most of its code is about people: a double click, a printer that is
off, a queue of customers, a till that was switched off at the wall.

## Folders

| Folder | What |
|---|---|
| `main.tsx` | Starts logging, holds the reload keys, mounts `CoreProvider` and `App` |
| `App.tsx` | Decides which state the app is in, and the shell: sidebar and the current page |
| `entry/` | Screens before the shell: `Login`, `Recover` (the recovery code), `CouldNotStart` |
| `pages/` | One file per sidebar screen, with a folder of parts beside the bigger ones |
| `ui/` | Shared pieces of screen: dialogs, banners, the sync card, Get help, `components.tsx`, `icons.tsx`, `styles.css` |
| `core/` | The app's own logic that is not a shop rule: start-up, the driver wrappers, printing, sync loop, backup, updates, logging, the device store. Every Tauri call lives here |
| `help/` | `articles.ts` (the help articles in the app) and `releaseNotes.ts` (What's new) |

`apps/pos/src/core/` is not `packages/core`. When the manual says "core" on
its own it means the package.

## Starting up

`main.tsx` runs two things before React, because a failure there has no
screen to show it on: `startLogging()` and `holdTheKeys()` (the keys that
would reload the webview are taken, so a cashier cannot sign the counter out
by accident mid-queue).

Then `CoreProvider` (`core/CoreProvider.tsx`) starts the shop, **once per
process** (a shared promise, because React's StrictMode runs effects twice in
development and two migrations at once would collide):

1. Abandon any transaction Rust still holds from a reload mid-save.
2. Ask Rust whether the database opened at all (`core/startup.ts`). A file that
   will not open used to stop Tauri creating a window, so the whole symptom
   was an icon that did nothing. Now the app starts and says what is wrong,
   with the Restore button reachable.
3. Check the bundle's migrations are not behind its code (`staleBuild`).
4. Establish the device id, and record the latest time this machine has seen
   (`witnessClock`), on the machine and not in the shop's database.
5. Take a copy if migrations are about to run, then `migrate` (chapter 4).
6. Reset `sync_state.applying`, move machine settings out of the shop's table
   (`adoptDeviceSettings`), finish a restore if one was in progress.
7. Decide: first run (setup), or apply the upgrade pass.

`App.tsx` then shows one of four things: `CouldNotStart`, the first-run
setup, `Login`, or the `Shell`.

## The database handle

```ts
const { db, user, shop } = useCore()   // or useDb(), useUser()
```

There is one `db` for the whole app, built in `CoreProvider.tsx` as three
layers:

```
nudgingDriver( serializingDriver( createTauriDriver(invoke) ) )
```

- `createTauriDriver` (from core): every statement is an `invoke` into Rust.
- `serializingDriver` (`core/writeLock.ts`): **one writer at a time,
  waiting rather than being refused.** Rust holds one transaction and refuses
  a second outright. The webview has several independent writers (billing,
  the sync loop, requests from other tills answered by `syncHost`, settings,
  backup), and a cashier submitting a bill during a 60-second merge used to get
  a raw error string. Reads are not queued.
- `nudgingDriver` (`core/nudgingDriver.ts`): after a write commits, start a
  sync round soon, so the other tills hear in seconds rather than at the next
  timer.

`apps/pos/test/architecture.test.ts` enforces that only those three files
touch the driver, and that no screen writes SQL: screens call core services.

## The shell and pages

There is no router. `App.tsx`'s `Shell` holds the current page in state and
renders it with a `switch`. The sidebar groups pages by what the person is
doing (`NAV_GROUPS`): Sell, Stock, Money, Review, Setup. A page only appears
if the signed-in role has it (`role_pages`, chapter 2); the shell checks
again when anything asks to go there.

- `core/nav.ts`: `goTo(page)` for the few places one screen hands off to
  another (Settings to a setup screen, a credit warning to the customer's
  account). Module-level slots rather than a context, so `App.tsx` does not
  thread a provider for one function.
- `CounterGate` wraps Billing and the Cash counter: they need this machine to
  hold a counter (chapter 3, *Counters*).
- Banners above the page come from `ui/`: out of date with the main
  (`OutOfDateBanner`), discrepancies, a restore on hold, the counter plan,
  What's new.

### The billing page

`pages/Billing.tsx` with `pages/billing/`: the cart (`cart.ts`,
`CartTable`, `lineSlots`), customer picker, totals, the payment dialog and
split tender, cash notes for change, open-price and batch dialogs, the tab
strip for held bills (`core/useBillTabs.ts`), correction bar, keyboard keys
(`useBillingKeys.ts`). The cart is saved as a draft as the cashier works
(`saveDraft`), so a bill survives a crash, a power cut or switching screens.
Paying calls `submitBill` and then prints.

## Writing from a screen: useAction

Any button that moves stock or money goes through `useAction`
(`core/useAction.ts`):

```ts
const { busy, run } = useAction(setError)
<button disabled={busy} onClick={() => run(async () => { … })}>
```

It guards with a ref, not state, because state set in one click is not yet
what a second click reads. It always clears `busy`, even when the work
throws, and puts the error on the screen. Before it, Stock In and the drawer
had no guard (a double click received a delivery twice) and other screens
left the button stuck on "Working…" after an error.

A service's refusal (`{ ok: false, code }`) is a normal result the screen
explains in words. A thrown error is a fault, shown through `useAction`'s
error, logged, and caught by `ErrorBoundary` if it escapes a render.

## Searching

Every search box goes through `ui/useSearch.ts`. A search waits a moment
before asking, so the list on screen answers a slightly older question. The
list carries the term it was found for, and acting on it from the keyboard
goes through `latest()`, which asks again if the list is stale. Without that,
a scanner typing thirteen digits and Enter faster than the wait put the
first item in the catalogue on a bill for a barcode the shop did not have.
The architecture test refuses a screen that times its own search, as seven
did.

## Printing

`core/print.ts` builds a receipt with core's `Receipt` functions and sends the
bytes through a `ReceiptPrinter`: in the till that is three Tauri commands
(`list_printers`, `default_printer`, `print_receipt`), in a test it records
what would have been printed. The bytes a shop's printer receives are exactly
the bytes the test reads.

- Roll receipts are ESC/POS bytes. Text a thermal printer cannot draw, such as
  Tamil, is drawn as an image line (`core/lineRaster.ts`); the shop's logo
  likewise (`logoRaster.ts`).
- A4 invoices and statements are HTML (`core/printHtml.ts`,
  `printInvoices.ts`, `pdf.ts`), from core's `invoiceHtml` and the shop's own
  formats.
- Shelf labels: `pages/inventory/LabelsDialog.tsx` with core's `labels.ts`.
- `printOnce.test.ts` and `printOnSave.test.tsx` hold that a bill prints once.

## Sync, backup, updates and support in the app

Each is a thin layer over core and Rust:

| File | Job |
|---|---|
| `core/syncLoop.ts`, `syncHost.ts`, `syncFetch.ts`, `syncStatus.ts`, `syncNotice.ts` | When to sync; answering other tills; what the sync card says (chapter 5) |
| `core/joinShop.ts`, `shopCopy.ts` | Joining a shop by copy |
| `core/backup.ts`, `backupFolder.ts`, `restore.ts`, `restoreHold.ts`, `vendorBackup.ts` | Daily backups, restore, and the sealed backup mailed to the vendor |
| `core/updater.ts`, `readiness.ts`, `version.ts`, `outOfDate.ts` | Updates (chapter 9) |
| `core/health.ts`, `reportOut.ts`, `diagnostics.ts`, `log.ts` | The health report and logs |
| `core/support.ts`, `supportData.ts`, `ui/GetHelp.tsx` | Get help: WhatsApp, phone, AnyDesk, sending support data |
| `core/device.ts` | The device store: settings about this machine |
| `core/webHost.ts` | Answering the storefront when this till is the main |

## Look and words

- **No rounded corners**, anywhere in the till, inputs included. `styles.css`
  sets `--radius` and `--radius-sm` to 0 and every rule uses them. (The
  storefront is the one exception, by the owner's choice.)
- Words on screen are plain sentences that say what happened and what to do,
  not codes. A refusal's `code` becomes a sentence in the screen that shows it.
- Help for shopkeepers is in `help/articles.ts`. Release notes are in
  `help/releaseNotes.ts`, and What's new shows only the running version's
  notes.
- The screens are in English. Bills, receipts and formats can be printed in
  Tamil (core's `docWords.ts`, `wording.ts`); a Tamil-language till is
  planned, and the owner proofreads every translation.

## Testing screens

`apps/pos/test` runs in jsdom against a **real migrated SQLite database**
through the Node driver, not a mock: `vitest.config.ts` gives the `pos`
project aliases so a screen test can import the Node driver and the
migrations, while `vite.config.ts` makes sure the app bundle itself never
can. Licence signatures are checked by the real code.

Typical shape: migrate a fresh database, seed what the test needs through
core services, render the component inside the providers, act with Testing
Library, and assert on what the person sees and on the database.

`apps/pos/test/architecture.test.ts` holds the app's shape:

- no SQL outside the driver files, and no driver calls in screens;
- no `@tauri-apps` import outside `core/`;
- no component declared inside another (it remounts on every render);
- no search box timing its own search;
- no file over 500 lines.

Run them from the repository root: `npx vitest run apps/pos/test/<file>`.
