import { describe, it, expect } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * Sync runs every after-merge repair a feature registers, and names none
 * (`services/sync/afterMerge.ts`).
 *
 * The price of that is one way to go wrong silently: a step that is never
 * registered never runs, and a cache after a merge is then left wrong with
 * nothing to notice until the weekly replay. So: loading the core, as the app
 * does, registers every step, in the order they must run; and the sync folder
 * imports none of the features, so the tangle the modularity review found
 * cannot grow back one import at a time.
 */

const SYNC = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'services', 'sync')

describe('after a merge', () => {
  it('the core, loaded as the app loads it, registers every repair, in order', async () => {
    await import('../src/index.js')
    const { afterMergeSteps } = await import('../src/services/sync/afterMerge.js')
    expect(afterMergeSteps().map((s) => s.name)).toEqual([
      'stock reversed twice', // before the stock is worked out from the movements
      'stock on hand',
      'loyalty points',
      'returned quantities',
      'order quantities billed',
    ])
  })

  it('sync imports none of the features whose caches it repairs', () => {
    const features = /from '\.\.\/(stock|stockReversals|loyaltyLedger|returns\/[^']*|documents\/[^']*)\.js'/
    const offenders = readdirSync(SYNC).filter((f) => f.endsWith('.ts'))
      .filter((f) => features.test(readFileSync(join(SYNC, f), 'utf8')))
    expect(offenders).toEqual([])
  })
})

describe('the kinds of document the books know', () => {
  it('registers every voucher type, each with its builder and its missing-from-the-books query', async () => {
    await import('../src/index.js')
    const { voucherKinds } = await import('../src/services/ledger/kinds.js')
    const kinds = voucherKinds()
    expect(kinds.map((k) => k.type).sort()).toEqual(
      ['bill', 'cash_payout', 'cash_session', 'payment', 'sales_return', 'stock_entry', 'supplier_opening'])
    for (const k of kinds) expect(k.missing, k.type).toMatch(new RegExp(`^SELECT '${k.type}' AS type`))
    expect(kinds.filter((k) => k.reversalStock).map((k) => k.reversalStock).sort())
      .toEqual(['bill_reversal', 'sales_return_reversal', 'stock_entry_reversal'])
  })
})
