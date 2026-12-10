# 9. Releases and support

How a new version reaches a shop, how to stop it if it is wrong, and how to
help a shop that rings. The plan behind it is `docs/specs/update-rollout.md`
(16 steps, with the owner's decisions) and `docs/specs/support-kit.md`.

## The principles

- **Nothing reaches a shop until a person publishes it.** A tag makes a
  draft; the owner presses Publish.
- **A release goes to named shops first**, then wider, never to everyone on
  the first day.
- **A shop's tills move together.** Targeting is decided by the shop id, so
  every till of one shop makes the same decision.
- **Downloading is always allowed; installing waits for the drawer to be
  closed** (`services/update.ts`), because an update restarts the app.
- **A copy is taken before any migration** runs (chapter 4), and every signed
  installer is kept for ever, so any release can be gone back to.

## Before you release

1. **Tests and types pass** on `phase-2-foundations`: `npm test`,
   `npm run typecheck`, `cargo test --workspace`.
2. **Bump the version** in `apps/pos/package.json` (and the matching line in
   `package-lock.json`). It is the one version number; `tauri.conf.json` reads
   it by path.
3. **Write the release notes** in `apps/pos/src/help/releaseNotes.ts`, a new
   entry at the top: a title and a few points in a shopkeeper's words. What's
   new shows only the running version's entry (`notesFor`). Never edit the
   entry of a version that has shipped.
4. **If the release carries a breaking migration**, the notes must say to
   update every till the same day, main first (chapter 4).
5. **Preflight it on real shops' data** (below): the newest backup of each
   shop that will get it first, brought up to this build's schema on a copy.
   GREEN to go.

## Cutting it

```sh
git tag v0.9.1
git push origin v0.9.1
```

The tag must be pushed from `phase-2-foundations`. It runs
`.github/workflows/release.yml`:

| Job | What it does |
|---|---|
| tag and settings | The tag is `vX.Y.Z` and matches `package.json` (`release.ts check`); every repository setting the build needs is there |
| ci | The full tests, typecheck, and `cargo test` on Linux and Windows, with an unsigned installer |
| release pair | The last released till and this build run side by side and must still sync (`tools/release-pair.mjs`) |
| soak and catch-up | Many rounds over time, and a till far behind catching up |
| installer, signature and latest.json | Only after the three above: the signed installer, `latest.json` (`release.ts manifest`), sourcemaps, and a **draft** release on `tkt-2605/shopos-releases` |

The build's values (support phone and WhatsApp, the vendor's public support
key, the portal address, where reports go, the mail server) come from the
repository's variables; the updater's private key from its secrets. The
updater's public key and feed are merged into the config here only
(`release.ts config`), so no other build ever updates itself.

Watch it with `gh run watch` or on GitHub. If a job fails, the draft is not
made; fix the cause, delete the tag locally and on GitHub, and tag again. A
tag can only be reused while no draft exists for it; once a version is
**published**, it is never rebuilt: make the next patch version instead.

## Choosing the shops

Every till reads the same `latest.json` from the public releases repository,
and there is no server to choose for it. So the manifest carries a `shops`
field and **each till decides for itself** from its shop id
(`domain/updateTarget.ts`): `only` (these shops), `hold` (never these) and
`percent` (this share of the rest, by a hash of shop and version, so the first
shops differ from one release to the next; 0 halts the release). Shops are
named by the first eight characters of their shop id, as on their reports and
Licence screen.

`RELEASE_FIRST_SHOPS` in the repository variables sets the first shops for
every draft. When it is unset, **an untargeted draft is for every shop**, so
target it before publishing:

```sh
PATH=<folder with gh>:$PATH RELEASE_REPO=tkt-2605/shopos-releases \
  npx tsx tools/release.ts target v0.9.1 --only 01a11301,01a12705
```

This rewrites `latest.json` on the draft. Download it and look at the
`shops` field before publishing. `tools/release.ts check v0.9.1` confirms the
version matches.

Then **publish** the draft on GitHub. Tills check for updates on their own;
each one in a targeted shop downloads, and installs once its drawer is
closed.

## Widening, halting, fixing

- **Widen** once the first shops have run a day or so without new crashes:
  `release.ts target vX --percent 50`, then `--all`. With
  `SHOPOS_PORTAL_URL` and `SHOPOS_ADMIN_TOKEN` set, `target` asks the portal
  for crash figures and refuses to widen a release that crashes noticeably
  more than the one before it (`crashGate`, tested in
  `releaseSafety.test.ts`; `--despite-crashes` overrides). Without them it
  warns that the figures were not checked, and widens anyway. Narrowing and
  halting are never held.
- **Halt** a bad release: `target vX --percent 0`. Tills that have not
  installed it stop being offered it.
- **Freeze** a shop on the release it has (an owner who wants no surprises, a
  shop being watched): `release.ts freeze <shop> --why "…"`, `thaw`,
  `frozen`. The list is `release-holds.json` at the repository root, reviewed
  like code, and every manifest and retarget honours it. Naming a frozen shop
  in `--only` sends it that one release on purpose.
- **Hotfix**: `release.ts hotfix` checks a hotfix is the next patch after a
  release that is out, cut from that release and nothing newer, so it carries
  one fix and nothing untested. Its tag message names its first shops
  (`shops: a, b`).
- **A till broken by a migration**: restore the copy taken before the update
  (`before-schema` in its backups), run the previous installer, and let sync
  bring back bills from the other tills. Bills rung on that till after the
  update and never synced are lost by the restore; say so before doing it.

## On the till

- `apps/pos/src/core/updater.ts` talks to the Tauri updater plugin;
  `services/update.ts` decides whether to install (never with a drawer open).
- **Ready to update?** (`services/readiness.ts`, `ui/UpdateLine.tsx`): a
  damaged file, books that do not balance, or changes not yet sent to the
  main stop the update; other things warn. The answer also goes into the
  health report, so the console shows how many of a shop's tills are ready.
- A till does not install past its main (`versionGap.ts`).
- After an update, What's new shows that version's notes.

## Support

### What reaches the vendor without anyone asking

- **The daily health report**, to the portal and by mail (chapter 7): checks,
  counts, errors, faults, readiness. No customer, money or credential. The
  console shows alerts, and a digest at 08:00 lists what needs looking at.
- **The nightly backup**, sealed to the vendor's public key and mailed from
  the shop's own address to `SHOPOS_REPORTS_TO` (`vendor_backup.rs`). It
  arrives as a `.sod` attachment.

### What the shop sends when asked

- **Get help** (`ui/GetHelp.tsx`): ring, WhatsApp, or AnyDesk. The AnyDesk
  steps: download it, open it, read out the number, which the till sends by
  WhatsApp with the shop's details already filled in.
- **Send data to support**: the owner retypes their password, and the
  database goes to the portal from a copy with secrets removed (and customers
  too, if chosen), sealed to the vendor's key, deleted after thirty days.
- **Diagnostics**: one zip with logs and redacted settings, for WhatsApp.

### The vendor's keys

Three keypairs, each made by its own command, each kept apart:

| Key | Made by | Private half lives | Opens or signs |
|---|---|---|---|
| Support | `tools/support/keygen.ts` | `~/.shopos/support-key.json` on the vendor's PC only | Opens `.sod` backups and support data |
| Repair | `tools/support/keygen.ts --repair` | `~/.shopos/repair-key.json`, offline | Signs repair packs and switch boards |
| Licence | `apps/portal/src/cli.ts keygen` | `deploy/portal/portal.env` (git-ignored) | Signs licences |

None of the private halves ever goes in the repository or in Drive. The
updater's signing key is a fourth, held only in the repository's secrets.

### The workbench

`tools/support/support.ts`, run on a `.sod` (opened with the support key), a
folder `open.ts` made, or a plain `shop.db`. It always works on a copy,
brought up to this code's schema; the file given is never written to.

| Command | Use |
|---|---|
| `check <file>` | Every check (books, stock, discrepancies, sync leftovers) as one page; `--json` for a ticket |
| `timeline <file> --doc <no>` | Everything that touched one document |
| `diff <a> <b>` | Why two tills disagree |
| `preflight <file>` | This build's update on a copy of the shop: GREEN or RED, with counts of bills, ledger lines, items, customers |

`tools/support/open.ts` opens a `.sod` into a folder with `shop.db`.

To preflight a shop's latest backup: save the `.sod` from the mail into a
new empty folder (downloaded files are untrusted), then
`npx tsx tools/support/support.ts preflight <path>.sod`. **Never point the
tools at a shop's live database**; always a copy.

### Fixing a shop without a visit

- **Repair packs** (`tools/support/pack.ts`): a signed, single-use fix for
  one shop, sent as text by WhatsApp. The owner applies it from Settings,
  Help, Apply a fix from support. The till previews it in words first, and
  each repair runs in its own transaction with an audit row. Repairs:
  `reconcile` (stock, returned quantities, fulfilment, loyalty, reversals),
  `retry_set_aside`, `free_counter`, `renumber_from`, `reset_peer_cursor`.
  Find the ids with `check` or `timeline`.
- **Switch boards** (`tools/support/switches.ts`): turn a feature off at some
  shops or all of them without a release (`startup_sync`, `stock_check`,
  `daily_reports`, `needs_attention_banner`, `online_orders`), signed with the
  repair key and put out through the portal. Tills pick it up within half an
  hour. **Nothing that takes money can be switched off.** A board replaces the
  last one whole.
- **Remote help** with AnyDesk, when the shop sends its number.

### A support call, in order

1. Read the shop's latest health report on the console, and the alerts.
2. Open its latest backup with `support.ts check`.
3. If two tills disagree, get both and `diff` them.
4. For one document, `timeline`.
5. Fix by repair pack where one fits; by a switch if a feature is
   misbehaving everywhere; by a release if it is a bug. Anything that changes
   money, the books or sync goes through a test that shows the fault first.
