import { describe, it, expect } from 'vitest'
import { FEATURE_LIST, FEATURE_PACKS, packSwitches, packOf } from '../src/domain/featureList.js'
import { FEATURES_OFF } from '../src/services/features.js'
import { ADD_ONS, GATED } from '../src/domain/licence.js'

/**
 * One list of every feature, held to what exists: a switch added to
 * `services/features.ts`, an add-on to `ADD_ONS` or a gate to `GATED` without a
 * line in `domain/featureList.ts` fails here, so the list cannot fall behind.
 */

const of = (kind: string) => FEATURE_LIST.filter((f) => f.kind === kind).map((f) => f.key).sort()

describe('the features list', () => {
  it('names every shop switch, every add-on and every plan gate, once', () => {
    expect(of('switch')).toEqual(Object.keys(FEATURES_OFF).sort())
    expect(of('addon')).toEqual([...ADD_ONS].sort())
    expect(of('plan')).toEqual([...GATED].sort())
    const keys = FEATURE_LIST.map((f) => f.key)
    expect(new Set(keys).size).toBe(keys.length)
  })

  it('starts a shop Simple: every switch off, as a new shop has them', () => {
    expect(packSwitches('simple')).toEqual(FEATURES_OFF)
    expect(packOf(FEATURES_OFF)).toBe('simple')
  })

  it('switches on what a pharmacy needs, and knows the pack again from the switches', () => {
    const pharmacy = packSwitches('pharmacy')
    expect(pharmacy.batchExpiry).toBe(true)
    expect(pharmacy.tieredPricing).toBe(false)
    for (const { id } of FEATURE_PACKS) expect(packOf(packSwitches(id))).toBe(id)
  })

  it('calls a shop that changed one switch after choosing a pack custom', () => {
    expect(packOf({ ...packSwitches('wholesale'), batchExpiry: true })).toBe('custom')
  })

  it('gives every pack but Simple something, so no two packs are the same', () => {
    const seen = FEATURE_PACKS.map(({ id }) => JSON.stringify(packSwitches(id)))
    expect(new Set(seen).size).toBe(FEATURE_PACKS.length)
  })
})
