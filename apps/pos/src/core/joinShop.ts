import { askToJoin, pollJoin, pairWith, type SqlDriver } from '@shopos/core'
import { servingOn } from './syncHost'
import { syncFetch } from './syncFetch'
import { runOnce, startSyncLoop } from './syncLoop'
import { takeACopy, knockAsWhatWeAre, offerEverythingIfRejoining } from './shopCopy'

/**
 * A new till joining a shop another till already runs: knocking and waiting to
 * be let in, or typing the code read off the other till.
 *
 * Out of `CoreProvider` (roadmap Phase 2). `settle` is what the provider does
 * once the shop is here -- read the counter, the look, the shop's rules -- since
 * that is state the provider holds.
 */
export function shopJoining(db: SqlDriver, settle: () => Promise<void>) {
  function urlOf(address: string): string {
    const bare = address.trim().replace(/\/+$/, '')
    return bare.startsWith('http') ? bare : `http://${bare}`
  }

  /* Where to call back. A till that is not listening yet sends nothing and is
     recorded when it first makes a signed request instead -- but if it is
     listening, saying so now is the difference between the other till being
     able to start a round and only ever answering one. */
  async function mineToGiveOut() {
    return { listenPort: (await servingOn())?.port ?? null }
  }

  async function theShopHasArrived() {
    // A till that already had the shop merges both ways instead. See `shopCopy.ts`.
    if (await offerEverythingIfRejoining(db)) {
      await runOnce(db, true)
      startSyncLoop(db)
      return
    }

    /* Restarts into the copy when it works. Not after a person has had to
       wait through the feed for a shop of any size. */
    if (await takeACopy(db, await mineToGiveOut())) return

    /* Everything, in batches, through the loop the app already runs rather than
       a second path that could differ from it. `force` because the loop's own
       backoff has no opinion yet about a peer it has never met. */
    await runOnce(db, true)
    await settle()
    startSyncLoop(db)
    /* Not `ready` yet. That swaps the join screen for the sign-in one, and the
       join screen still has to ask which counter this machine is -- skipped,
       the machine falls back to the other till's counter and both mint the
       same invoice numbers. The join screen reloads once that is answered. */
  }

  return {
    /** Knocking. Nothing is granted here; the other till's shopkeeper decides. */
    async askToJoinShop(address: string) {
      await knockAsWhatWeAre(db)
      return await askToJoin(urlOf(address), null, syncFetch, await mineToGiveOut())
    },

    /** "May I yet?" — and, once allowed, the shop arrives. */
    async waitToJoinShop(address: string, requestId: string) {
      const answer = await pollJoin(db, urlOf(address), requestId, syncFetch, await mineToGiveOut())
      if (answer.state === 'ALLOWED') await theShopHasArrived()
      return answer
    },

    /** The bottom rung: a code read off the other till, for a network that
     *  answers no shouts. `pairWith` settles it in one request. */
    async joinShop(input: { address: string; code: string }) {
      await knockAsWhatWeAre(db)
      await pairWith(db, urlOf(input.address), input.code.trim(), null, syncFetch, await mineToGiveOut())
      await theShopHasArrived()
    },
  }
}
