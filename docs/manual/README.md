# The ShopOS developer manual

How ShopOS is put together, and how to change it without breaking a shop.

Written for two readers: the person who built it, a year from now, and the
first person who joins them. It explains from the ground up but does not
repeat what the code already says well. When a chapter says *why* something
is the way it is only briefly, the long argument is in `docs/specs/` and the
chapter points there.

## Where this sits among the other documents

| Document | What it is for |
|---|---|
| `docs/manual/` (this) | How the code works today, and how to work on it |
| `CLAUDE.md` | The rules in one page, read at the start of every session |
| `docs/schema.md` | Every table and column, generated from the migrations |
| `docs/specs/progress.md` | Where the plan has got to, and the findings behind it |
| `docs/specs/*.md` | One spec per phase or feature: the decisions and arguments |
| `docs/decisions.md` | Shorter decisions that did not need a spec |
| `deploy/portal/README.md` | Running the vendor portal |

If this manual and the code disagree, the code is right and the manual is a
bug: fix it in the same commit as the change that made it wrong.

## Chapters

1. [Orientation](01-orientation.md): what ShopOS is, its parts, how to build, run and test it
2. [The rules](02-the-rules.md): money, quantities, tax, dates, documents, ledgers, permissions, and where each is enforced
3. [Core, area by area](03-core.md): how a service is written, then each published area
4. [The database and migrations](04-database.md): the connection, drivers, typed queries, migrations, additive or breaking, what a synced table carries
5. [Sync](05-sync.md): the main till, the change feed, a round, the merge rule, joining by copy, pairing, testing
6. [The till app](06-till-app.md): start-up, the database handle, the shell and pages, writing from a screen, printing, testing screens
7. [The Rust side](07-rust.md): the database and its watchdog, files and identity, backup and restore, printing, what leaves the building, adding a command
8. [The portal and licensing](08-portal-and-licensing.md): plans and tiers, the licence code, the till side, the portal routes, issuing, health reports and the console
9. [Releases and support](09-releases-and-support.md): cutting a release, choosing shops, widening and halting, the vendor keys, the workbench, repair packs
10. [Recipes for common changes](10-recipes.md): a column, a table, a kind of document, a permission, a setting, a switch, a report, a receipt, a label layout
11. [The tests](11-tests.md): the projects and numbers, helpers and kinds of test, the bench, CI, writing a test, when tests fail

[cleanup-list.md](cleanup-list.md) holds what reading the code for this
manual turned up: words gone out of date, guards worth adding, and a few
behaviour changes that wait for the owner. Each is fixed as its own change,
with the full tests run, and taken off the list when it is done.
