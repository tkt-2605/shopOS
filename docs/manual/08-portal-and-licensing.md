# 8. The portal and licensing

The till works offline and needs nothing from the vendor to take money. The
portal is the vendor's side: it issues licences, receives every till's daily
health report, holds data a shop sends to support, and shows all of it on a
console. It is the only part of ShopOS that is online by design.

The decisions are in `docs/specs/licensing-and-accounts.md` and
`docs/specs/support-kit.md`. Running it is in `deploy/portal/README.md`.

## Licences

### The rule above all others

**A licence never stops a shop billing.** Not lapsed, not missing, not
forged, not when the clock is wrong, not when the portal has been
unreachable for a year. A licence gates what the vendor chooses to sell, and
never anything a shop needs to take money. Chapter 2 has how this is held,
including what happens to extra counters when a plan ends.

### Plans and tiers

The plans a shop is sold (decided 27 September 2026) map onto four tiers in
code (`packages/core/src/domain/licence.ts`):

| Plan | Tier | What it is |
|---|---|---|
| Free | `single`, or no licence at all | One counter, for ever |
| Business | `multi` | Several counters, bought once, permanent |
| Cloud | `cloud` | Monthly; several counters while it is paid, plus the cloud services |
| (later) | `branches` | Several shops |

A tier includes everything below it. What the tiers gate is `GATED`:
`multiTill` (adding a till), and four features that are not built yet
(`cloudPeer`, `phoneView`, `diagnosticsUpload`, `branches`).

`multiTill` gates **adding** a till, never **syncing** with one already
added. A lapse that stopped sync would leave two counters taking money that
never merged, which is far worse than an unpaid invoice. So the gate sits on
the door (`letThemIn` and the "Add a till" button), never on the wire.

**Add-ons** are granted to one shop at a time, outside the ladder
(`ADD_ONS`, today only `onlineOrders`). A Cloud licence does not switch on a
storefront; a code that names `onlineOrders` does. A shop is let in by
issuing it a licence, not by a release.

A shop can hold several codes at once (`Grant` in `services/licence.ts`),
because a Business licence never expires while a Cloud one recurs.

### The code

A licence is a string: `base64url(payload).base64url(signature)`, Ed25519
over the payload bytes. The payload says the shop id, tier, `paidThrough` (a
business date, or null for perpetual), the number of tills, when it was
issued, which key signed it (`kid`) and any add-ons.

It is deliberately not a JWT: a JWT's header names its algorithm, so a
verifier has to refuse to be told `none`. Here the algorithm is Ed25519
because the code says so and there is nowhere to write anything else. The
`kid` lets a key be rotated: a build carries the old and new public keys
until the last licence under the old one has expired.

### On the till

- The owner pastes a code on the Licence card (`ui/LicenceCard.tsx`).
  `installToken` verifies it (signature, and that it names this shop) and
  stores it in `settings`, so it **replicates**: pasting a renewal at one
  till renews them all. Every till verifies the signature itself; nothing
  installs a licence on another till's say-so.
- `stateOf(token, today)` gives `active`, `grace`, `lapsed` or `none`, on
  **business dates**, so a licence paid through the 31st lasts the whole of
  the shop's 31st.
- **Grace is 30 days** (`GRACE_DAYS`), not a week: the month a renewal fails
  for lack of money is the worst month to take a shop's off-site backup away.
- **The clock is witnessed, not enforced.** Refusing to run when the clock
  looks wound back would be refusing to sell. Each start records the latest
  time the machine has seen (`clock_high_water`, on the machine, not in the
  shop's database); an entitlement worked out well before it says
  `clockUnreliable`, and the screen says the date looks wrong.
- **Unconfigured fails closed and says so.** The public keys live in
  `packages/core/src/config/licensing.ts`, the one file to edit for a real
  deployment. A build with no keys answers `NOT_CONFIGURED`, never
  `BAD_SIGNATURE`. `licencePlaceholders.test.ts` pins the shape of that file:
  it once held the updater's minisign key by mistake, and every genuine
  licence was refused.

## The portal

`apps/portal` is plain Node: `node:http`, no framework, no dependency beyond
core. The routes are one function from request to response
(`src/http.ts`, `handle`), so the tests call it directly with no port.
`src/server.ts` binds it to a socket and caps bodies (64 KB, 2 MB for a
health report).

### Routes

| Route | Who | What |
|---|---|---|
| `GET /v1/health` | Anyone | Is it up |
| `POST /v1/auth/start`, `/v1/auth/verify`, `/v1/auth/sign-out`, `GET /v1/me` | An owner | Phone and one-time code sign-in |
| `GET /v1/licence/<shop>` | A till | The shop's current licence code |
| `POST /v1/licences` | The vendor (admin token) | Issue a licence |
| `GET /v1/shops/<shop>/tills` | The shop's owner | The shop's tills |
| `POST /v1/shops/<shop>/health` | Every till | The daily health report |
| `GET /v1/releases`, `GET /v1/switches` | Tills | Release information and remote switches |
| Data upload routes (`routes/data.ts`) | A till | Support data, sealed, in parts |
| `/console`, `/v1/console/*` | A signed-in vendor phone | The fleet, a shop's reports, data sent to support, releases, switches |
| `/privacy` | Anyone | The privacy page |

Owner accounts sign in with a phone and a one-time code (`src/auth/otp.ts`).
That account belongs to the owner and **never reaches the counter**: staff
sign in at the till with a username and password, offline. Codes go out by
a channel (`src/otp/`): the console (development, written to the log) or
Telegram today, with SMS and WhatsApp written out as placeholders that name
the paperwork each needs. Requests for codes are limited per address
(`auth/throttle.ts`).

### Issuing a licence

From a terminal, inside the container so it uses the portal's database:

```sh
docker compose exec portal node_modules/.bin/tsx apps/portal/src/cli.ts issue \
  --shop <shop id> --tier multi
docker compose exec portal node_modules/.bin/tsx apps/portal/src/cli.ts issue \
  --shop <shop id> --tier cloud --paid-through 2027-03-31
docker compose exec portal node_modules/.bin/tsx apps/portal/src/cli.ts show --shop <shop id>
```

Add `--features onlineOrders` for the online shop. Run the CLI with `npx tsx`
directly, never `npm run portal --`: from PowerShell npm swallows `--shop`
and friends as its own settings.

Every issue is a **new row**, never an update (`src/licences.ts`): "what did
we send them in March" is what a billing dispute asks. A shop that lost its
code is served the same bytes from history rather than re-signed.

The signing key is made once with `cli.ts keygen`. **The private half lives
only in `deploy/portal/portal.env`** (git-ignored) and the owner's own
backup of it: never in the repository, never in a build, never in Drive. The
public half goes into `config/licensing.ts`.

### Health reports and the console

Every till sends a health report daily (`health.rs`, `portal_out.rs`,
chapter 7): its checks, counts and errors, `faults.json`, and the app's own
findings. **No customer, no amount of money and no credential.** The first
report is answered with a key the till keeps and sends after that
(`src/health/store.ts`), so reports cannot be forged for a shop.

`src/health/alerts.ts` turns each till's latest report into alerts by the
rules in `docs/specs/support-kit.md`, part 2, as plain functions, so the
console, the morning digest and the tests all use the same rules, and a
rule can be changed and re-run over reports already received. Severity is
how soon someone should look: very little is P1, because a shop that cannot
bill on one counter still bills on another; the books and the database
itself are. The morning digest (`health/digest.ts`, 08:00 IST) lists P1 and
P2 only, and is sent to the vendor by Telegram (`health/runDigest.ts`). That
is the portal's own bot; the till's Telegram reports are the ones that went
on 19 Oct, replaced by mail.

`/console` lets in the phone numbers in `SHOPOS_VENDOR_PHONES`. It shows the
fleet, each shop's reports, which shops are frozen on a release
(`tools/release.ts freeze`, chapter 9), how many of each shop's tills said
they were ready to update, and data sent to support. Every look at one shop
is written to the support log.

### The portal's own database

The portal is one process the vendor runs and can stop for a minute, talking
to no copy of itself. So it does not follow the shop's migration rules: its
schema is an ordered list of statements and `user_version`, applied at boot
(`src/store.ts`, which says why). If there are ever two portals, that stops
being true.

## Running it

`deploy/portal/`: a Dockerfile, `compose.yml`, and `portal.env` (from
`portal.env.example`, git-ignored). It runs on WSL today at
`http://127.0.0.1:8787`, which is where local tills are built to report, and
is meant to move to a VPS as the same image and volume. A till that cannot
reach the portal keeps its reports in `outbox-portal/` and retries.

Checks: `curl http://127.0.0.1:8787/v1/health`, and
`docker compose logs -f portal`.

## Tests

`apps/portal/test/` (the routes called directly, and over a real port where
it matters), and in core: `licencePlaceholders`, `extraCounters`,
`multiTillGate`, `featureList`, `switches`, `aCodeThatNeverCrosses`.
