import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { LINE_SLOTS } from '../src/pages/billing/lineSlots'

/**
 * The bill on screen writes out a line's own cells and nothing a feature adds:
 * a feature's say about a line is a slot (`billing/lineSlots.tsx`). A source
 * rule, as `joiningIsNotSettingUp` is one: what matters is where the code is.
 */

const BILLING = join(process.cwd(), 'apps', 'pos', 'src', 'pages', 'billing')

describe('slots under a bill line', () => {
  it('are where the cart table gets everything a feature shows', () => {
    const table = readFileSync(join(BILLING, 'CartTable.tsx'), 'utf8')
    expect(table).toMatch(/<LineSlots /)
    expect(table.match(/\bfeatures\.\w+/g) ?? []).toEqual([])
  })

  it('each have a key of their own', () => {
    const keys = LINE_SLOTS.map((s) => s.key)
    expect(new Set(keys).size).toBe(keys.length)
    expect(keys).toEqual(['batch', 'priceSplit', 'short'])
  })
})
