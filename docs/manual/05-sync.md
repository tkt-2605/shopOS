# 5. Sync

A shop with several counters runs one copy of ShopOS on each, and every copy
holds the whole shop's books. Sync is how those copies come to agree, over
the shop's own network, when each of them may have spent the afternoon
offline billing on its own.

It is the part of the product where a mistake is quietest and most
expensive: a row applied on one till and not another shows up weeks later
as stock that does not add up. Read this chapter whole before changing
anything under `services/sync/`, and read the comments in the files too:
most of them record a bug that was found and why the code is now the shape it
is.

The decisions behind it are in `docs/specs/one-main-till.md` and
`docs/multi-device.md`.

## What "agree" means

The acceptance test is not "the LAN works". It is: **N tills, each having
billed offline for any length of time, converge to the same rows once they
can talk, over any connection graph**, with nothing lost and nothing
counted twice. The LAN is one way they talk. The test bench proves it over
lines, rings and meshes of tills, with clocks set minutes apart, replies
lost and tills switched off mid-round.

## The shape: one main till

Since 10 October 2026 a shop syncs through **one main till**
(`services/sync/layout.ts`):

- **Only the main listens and lets tills in.** A till dials the main; the
  main dials nobody. A till that does not listen is never given an address,
  so this falls out of pairing on its own.
- **A new till joins by taking a copy of the main's database** (below), not
  by receiving the shop row by row.
- **Who the main is travels in every hello, with an epoch.** The epoch goes
  up by one at each change of main. A till that hears a higher epoch follows
  it; a main that hears one steps down and becomes a till. Two mains at the
  same epoch are settled by the lower device id, which both sides work out
  the same way.
- **A change of main is a person's decision, never automatic.** Safe automatic
  failover needs three voters, and a two-till shop has two. `makeThisTheMain`
  is for the day the main is dead or stolen; `handTheMainTo` is the planned
  move, during which the old main keeps answering its tills until each has
  met the new one.

A till's role (`tillRole`) is one of:

| Role | Meaning |
|---|---|
| `alone` | No peers. Most shops |
| `main` | The till others join and dial |
| `till` | Syncs through the main |
| `equals` | Paired before there was a main; behaves as every till did then, until somebody makes one the main |

Every till holds the whole books and merges both ways, so exchanging rows
with a till that is no longer the main is never wrong. What makes two mains
dangerous is two groups of tills that never meet, and the epoch is what
stops that.

## The pieces

| Where | What |
|---|---|
| `packages/core/src/services/changefeed.ts` | What has changed here since a peer last asked |
| `services/sync/types.ts` | The contract between two tills: hello, batch, result |
| `services/sync/round.ts` | One round with one peer, and `syncUntilDone` |
| `services/sync/collect.ts` | What leaves this till |
| `services/sync/apply.ts`, `record.ts` | What arrives: deciding each record and writing it |
| `domain/merge.ts` | Which of two copies of a row wins. Pure |
| `services/sync/setAside.ts` | Records that cannot land yet: the quarantine |
| `services/sync/afterMerge.ts` | Caches each feature puts right after a merge |
| `services/sync/review.ts` | What a person is asked to look at afterwards |
| `services/sync/peers.ts` | Who this till knows; pruning the feed |
| `services/sync/layout.ts` | The main, roles, who listens, who may let a till in |
| `services/sync/copy.ts` | Joining by taking a copy |
| `services/syncAuth.ts` | Pairing keys and request signatures |
| `services/syncServer/` | The main's side of each request (`hello`, `fetch`, `offer`, `pair`, `copy`, `claim`) |
| `services/syncClient.ts` | `httpTransport`: the till's side, over HTTP |
| `domain/replicaShape.ts` | Which tables travel, as records or as lines, in what order (chapter 4) |
| `crates/shopos-net/` | The socket: listener, HTTP parsing, discovery. Knows nothing about replication |
| `apps/pos/src-tauri/src/sync_server.rs`, `sync_client.rs` | The app's commands around the crate |
| `apps/pos/src/core/syncLoop.ts` | When the till syncs |

The sync code **knows nothing about networks**. A round is handed a
`SyncTransport` (three calls: `hello`, `fetch`, `offer`), and the tests point
two real databases at each other through an in-process transport. Every bug
that matters here (a row applied on one side only, a cursor moved before the
batch arrived, an edit overwritten) needs no network to happen and none to
reproduce. Equally, the Rust side knows nothing about replication: it takes a
request off the socket, hands it to the webview, and writes back the answer.
There is one implementation of the protocol, in TypeScript.

## The change feed

Every replicated table has triggers (migration 021) that note each changed
row in `change_feed`: table, row id, `upsert` or `delete`, and a sequence
number. The feed is **a set of what is dirty, not a log of what happened**:
one row per changed record, replaced each time it changes, so a price edited
forty times before anyone asks is one entry. It holds no copy of the data.
The row itself is read when it is sent, because a stored copy would be a
second version of the truth.

Line tables (a bill's items, payments) feed their **parent**, so a bill
travels whole. Half a bill is not a smaller bill, it is a wrong one.

While a merge is writing another till's rows, `sync_state.applying` is 1 and
every feed and revision trigger stands aside, so arriving rows are not fed
back out as news.

Each peer has two cursors in `sync_peers`: `their_cursor` (how far this till
has read into theirs) and `my_cursor` (how far they have confirmed reading
into this one's). `pruneAcknowledged` drops feed entries every peer still in
touch has confirmed. A peer not heard from for 30 days (`FEED_LEASE_MS`) stops
holding the feed back, and is sent the whole shop if it returns.

## One round

`syncWith(db, transport)` in `services/sync/round.ts`. The till dials; the
main answers.

**1. Hello.** Each side says who it is: device, shop, schema version and
floor, which counter it bills on, who it thinks the main is and at what
epoch, how far its feed goes, its clock, its app version. Before a single row
moves, the round is refused if:

- the other till's schema is below this build's floor
  (`MIN_PEER_SCHEMA_VERSION`, the last breaking migration), or this till is
  below theirs: `SCHEMA_MISMATCH`, and the screen says which side to update;
- they are a different shop (`DIFFERENT_SHOP`): two separately set-up shops
  each have their own Admin role, counter and price list with the same names
  and different ids, and there is no merge for that;
- it is the same device (`SAME_DEVICE`), or both bill on the same counter
  (`SAME_REGISTER`), which would mint the same invoice numbers.

Then it records what the peer said about itself and hears who the main is.

**2. Pull.** Fetch up to 200 records after `their_cursor`, apply them
(below), and move `their_cursor` to where the batch ended.

**3. Push.** Collect this till's changes after the cursor the peer reported,
offer them, and move `my_cursor` to **the smaller of** what the peer
acknowledged and what was actually sent. A cursor moved because a batch was
posted, rather than because it was confirmed, is a row lost with nothing
recording it went missing.

Pull comes before push so that a batch sent is built from a database that has
just taken in everything the other side had.

**4. Repeat.** `syncUntilDone` runs rounds while either side has more, up to
50. Progress is measured by the cursors moving, not by rows landing: a peer
that already holds a batch applies none of it and that is still progress.

## Applying a batch

`applyBatch` (`sync/apply.ts`) takes a whole batch in **one transaction**,
with `applying` set. For each record (`sync/record.ts`):

1. **Is it a table this till knows?** A table from a newer build is skipped
   (`ignoredTables`). Columns this till does not have are dropped
   (`ignoredColumns`): a till one additive migration ahead sends columns an
   older one has never heard of, and inserting them would fail every round
   for ever.
2. **Is it allowed?** A submitted or cancelled document here is protected by
   `refusedAsSubmitted` and `refusedLinesOfSubmitted` (chapter 2). A refusal
   goes to `sync_conflicts` with a sentence saying why.
3. **Which copy wins?** `decideRow` in `domain/merge.ts`, in order:
   1. **A document's status only goes forward.** Cancelled beats submitted
      beats draft, whatever the revisions.
   2. **Higher `rev` wins.** A revision rises on every local edit (by
      trigger), so a higher one has had more edits applied.
   3. **Equal revisions: later `updated_at` wins.** Second, not first,
      because two tills' clocks are not the same clock; a till an hour slow
      would otherwise lose every disagreement.
   4. **Still equal: the higher device id wins.** Arbitrary on purpose. What
      matters is that **both tills decide the same way**, or they disagree
      for ever.
4. **Write it**, replacing the record's lines outright with the winner's.
   A line-by-line merge of two versions of one bill makes a bill neither till
   ever had.

**Contested edits.** A higher revision does not prove the loser's edit was
seen. Two tills editing one price offline both raise its revision, and one
person's edit is dropped. The merge does not guess this from revisions: a row
that is in **both** tills' change feeds since they last agreed is certainly a
concurrent edit, and is recorded in `sync_conflicts` for a person to look at
(`recentConflicts`, `sync/review.ts`). Nothing retries these; only a person
can say whether it mattered.

**The quarantine.** A record that cannot land, such as a row whose parent has
not arrived yet, is not allowed to stop the batch behind it. When the
transaction would fail, the batch is applied again with a savepoint per
record, and the one that will not land is put in `sync_quarantine`
(migration 038). Every later merge retries what is parked there, and the
first time it lands it is forgotten. Quarantined counts are reported,
because the cursor has moved past them and the sending till will prune its
own entry: after that, the quarantine is the only record the row existed.

**After the merge.** Several figures are caches of rows that travel
separately: stock on hand of its movements, a bill line's returned quantity
of its returns, a loyalty entry's spent points of its redemptions. Each
feature registers its own repair step with `afterMerge(...)` beside its own
code, and sync runs whatever is registered, in order, for just the records
that arrived. Sync imports none of the features
(`afterMergeGuard.test.ts`). A repair that could only go in the direction
that gives away money or points is left as it is and counted (`cachesHeld`)
instead; `findDiscrepancies` shows it if it stays.

**Two tills cancelling one document.** The books are safe (their entry ids
are derived from the document, so both tills write the same rows), but each
till's stock reversals get their own ids. `stockReversals.ts` answers the
extra set with a movement of its own, derived from the row it answers, so
every till writes the same correction (chapter 3).

## Joining: a copy, not the feed

A new till does not receive the shop through the feed. That would be
thousands of rounds for a big shop, and would re-send the whole shop to every
till already paired. Instead (`sync/copy.ts`):

1. The new till pairs with the main (below).
2. It asks for a copy. The main takes a `VACUUM INTO` in Rust and offers it
   with a one-time token, its size, its SHA-256, and **the feed position it
   was taken at**.
3. The new till downloads it in chunks (`/copy-part`) that never pass
   through the webview, checks the hash, and installs it as a restore,
   carrying across its own tables (who it is, its peers).
4. It restarts on the copy and syncs from the feed position onwards.

Only a till that has never been set up takes a copy (`wouldLoseWork`).
Any other till may hold bills that are on no other machine, so it joins by
the feed instead, where both sides merge and nothing is replaced. This used
to ask the feed what had not reached the main, which is the wrong question
after a main dies: what the dead main had acknowledged was pruned, and the
copy from the new main would have erased those bills.

This is the same thing every replicated database with a leader does: a
snapshot that records its log position, then the log from there.

## Pairing and signing

**Pairing** (`services/syncServer/pairing.ts`, `syncAuth.ts`) is done once per
till, by a person:

1. On the main, someone presses the button to let a till in. A pairing code
   is shown. It lives in memory only, for ten minutes, and is spent by one
   attempt, right or wrong.
2. On the new till, someone enters the code. The two tills exchange public
   keys and each derives the shared secret by **ECDH** from its own private
   key and the other's public key. **The secret never crosses the wire.**
3. Both screens show a few comparison digits so the person can check they
   are talking to the right machine.

**Every request after that** carries an HMAC-SHA-256 over who, when, a
one-time nonce and the exact bytes of the body, and every answer is signed
back, tied to its request. Requests more than five minutes off the receiver's
clock (`CLOCK_TOLERANCE_MS`) are refused. `/pair` is the only unsigned path,
and is refused unless a code is on offer.

What this does **not** do is hide anything: bills cross the shop's LAN in
clear. That is written down rather than implied away. TLS between tills
would mean certificates nobody in a shop can check; the planned answer (a
device id that *is* a certificate fingerprint, swapped at pairing) has its
column already (migration 047), unread.

**Finding the main** (`crates/shopos-net/src/discovery.rs`): a UDP broadcast
"is there a ShopOS till on this wire?" and a reply with the shop's name, id
and port, so nobody has to read an IP address off a screen. It grants
nothing; pairing still needs the code. It answers only while the till is
listening. A shop with one till never opens a port at all.

## The wire

`crates/shopos-net/src/http.rs` serves seven paths: `/pair`, `/hello`,
`/fetch`, `/offer`, `/copy`, `/copy-part`, `/claim`. It is a crate rather than
part of the app so the bench can run the same listener in a container with no
Tauri. Before anyone has proved anything it stays cheap: an unknown path, or
any request but `/pair` without a signature, is turned away once its head is
read; bodies are capped and read as they arrive; each request has an overall
deadline.

In the app, `sync_server.rs` hands each request to the webview and waits for
the answer. Timeouts grow outward: the merge has a budget (90 s,
`MERGE_BUDGET_MS`), the server waits longer than that for the webview, and
the client waits longer than the server. `timeoutsGrowOutward.test.ts` reads
the constants in both languages and fails if they invert. When they were the
other way round,
a long merge that committed was reported to the dialling till as a failure,
which then did the same ninety seconds again.

## When a till syncs

`apps/pos/src/core/syncLoop.ts`:

- **On every write.** `nudgeSync` starts a round shortly after anything is
  saved, so a bill rung at the front is on the back till in seconds.
- **On a timer, as a floor.** A till that dials its main asks every 15
  seconds; otherwise every 45. This catches a missed round, a peer that has
  come back, and changes made at the main (which never dials its tills).
- **Never overlapping itself**, and **backing off** a peer that does not
  answer, doubling up to a few minutes, reset the moment it answers.
- **Silent when it works.** Failures are recorded against the peer and shown
  on the Settings screen; a success says nothing.
- **Nothing at all** until a shop has paired.

## Versions across tills

Covered in chapter 4: across an additive migration, tills on either side
keep syncing, dropping what they do not know. Across a breaking one, a till
below the floor is refused at the hello until it is updated. The till also
notes which app version its main runs (`versionGap.ts`) so it does not
install an update past its main.

## Testing sync

| Layer | Where | What it proves |
|---|---|---|
| In-process, two or more databases | `packages/core/test/` (`sync`, `merge`, `submittedIsImmutable`, `cancelledOnTwoTills`, `twoClocks`, `syncInAnyOrder`, `aHubInTheMiddle`, `quarantine`, `oneMainTill`, `mainChanges`, `copyOfTheShop`, `sim.syncEdits`, …) | The rules, with real SQLite and no network |
| Over HTTP in one process | `syncOverHttp.test.ts`, `httpShop.ts` | The signing and the server handlers |
| Virtual tills | `tools/virtual-till/test/` (converges, offline-and-back, skewed-clocks, lost-reply, schema-skew, third-till, …) | Several tills with no window, over real sockets |
| Network namespaces | `tools/netns-bench/` (Linux) | Tills on separate network stacks, through the real Rust listener |
| Old and new release | `tools/release-pair.mjs`, run by `release.yml` | The last released till and this build, side by side, still sync |
| Soak | `release.yml`, `soak and catch-up` | Many rounds over time, and a till far behind catching up |

The simulation tests (`sim.*.test.ts`) run random sequences from a seed; a
failure prints its seed, and the comment in the fixed code usually names it
("found by the edits simulation, seed 32676").

When you change sync, add the failing case as a test first, in the smallest
layer that can show it.
