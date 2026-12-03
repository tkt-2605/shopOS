# The portal, in Docker

The vendor's portal (`apps/portal`): owner accounts, licence issuing, the health
reports every till sends, and `/console`. It runs on WSL now and moves to a VPS
later as the same image, the same `compose.yml` and the same volume.

## Run it

From WSL (the repository is reachable at `/mnt/c/Users/user/Downloads/shopos`):

```sh
cd deploy/portal
cp portal.env.example portal.env      # once; fill it in, never commit it
docker compose up -d --build
docker compose logs -f portal
```

It answers on `http://127.0.0.1:8787`, on WSL and on Windows. That is the
address the local tills are built to report to (`SHOPOS_PORTAL_URL` in
`apps/pos/src-tauri/.env`), so they send to it as soon as it is up. A till
that could not reach it keeps its reports in `outbox-portal/` and sends them on
its next retry.

Check it: `curl http://127.0.0.1:8787/v1/health`.

After a code change: `docker compose up -d --build` again. The volume, and so
every licence and report, is kept.

## Signing in to the console

`/console` lets in the phone numbers in `SHOPOS_VENDOR_PHONES`
(`+91XXXXXXXXXX:admin`). With `SHOPOS_OTP_CHANNELS=console` the sign-in code is
written to the log: `docker compose logs portal | tail`.

## Issuing licences

Needs `SHOPOS_LICENCE_KEY` (and its `SHOPOS_LICENCE_KID`) in `portal.env`,
made once with `npx tsx apps/portal/src/cli.ts keygen`. The private half is
as secret as the support key: never in the repository or in Drive. The CLI
runs inside the container against the same database:

```sh
docker compose exec portal node_modules/.bin/tsx apps/portal/src/cli.ts show --shop <id>
```

## Frozen shops and "ready to update"

The console shows, for each shop, whether it is frozen on its release and how
many of its tills last said they were ready to update; and for each till, what
its "Ready to update?" check found. Freezing is done with the release tool and
committed, since every release reads the same file:

```sh
npx tsx tools/release.ts freeze <shop> --why "owner asked, local main"
npx tsx tools/release.ts thaw <shop>
npx tsx tools/release.ts frozen
```

`compose.yml` mounts `release-holds.json` read-only, so a freeze made with the
tool shows on the console at once. A `git pull` can replace the file rather than
rewrite it, and a mounted single file then keeps showing the old one: after a
pull that changes it, `docker compose restart portal`.

## Back it up

The volume `shopos-portal_portal-data` holds the licences, owner accounts and
reports. Copy it out while the portal runs (SQLite's online backup is safe):

```sh
docker compose exec portal node -e "require('better-sqlite3')('/data/portal.db').backup('/data/backup.db').then(()=>console.log('ok'))"
docker compose cp portal:/data/backup.db ./portal-backup-$(date +%F).db
```

## Publishing it (not done yet)

A Cloudflare tunnel of its own, run by the `tunnel` service that is commented
out in `compose.yml`:

1. In the Cloudflare dashboard, Zero Trust, Networks, Tunnels: create a tunnel
   named `shopos-portal` and copy its token.
2. Give it the public hostname you choose (for example `portal.<your domain>`)
   pointing at `http://portal:8787`.
3. Put `TUNNEL_TOKEN=...` in `tunnel.env` beside this file (git-ignored), and
   uncomment the `tunnel` service.
4. Build the tills with `SHOPOS_PORTAL_URL=https://portal.<your domain>`.

This is separate from the storefront's tunnel, which Till 1 runs, so the portal
stays up whichever till is open.

## Moving to a VPS

Install Docker, copy this folder with `portal.env` and `tunnel.env`, restore
the volume from a backup, and `docker compose up -d --build`. The tunnel
follows the token, so the address and the tills do not change. Stop the WSL
copy first: two portals on one tunnel take turns answering.

## What WSL cannot do

- It is up only while this PC is on. Tills queue and retry, so nothing is lost,
  but shops see a late console.
- The RustDesk relay needs raw TCP and UDP ports, which a Cloudflare tunnel does
  not carry. It waits for the VPS; until then the Help button uses RustDesk's
  public servers or AnyDesk.
