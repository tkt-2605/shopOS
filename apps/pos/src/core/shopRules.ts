import { useState } from 'react'
import {
  loadFeatures, setFeature, FEATURES_OFF,
  loadStockPolicy, setStockPolicy, STOCK_POLICY_DEFAULT,
  loadRounding, setRounding, ROUNDING_DEFAULT,
  loadTaxScheme, setTaxScheme, taxSchemeAnswered,
  type SqlDriver, type SessionUser, type Features, type FeatureKey, type StockPolicy, type Rounding, type TaxScheme,
} from '@shopos/core'

/**
 * The shop's own rules, as the screens read them: which features are switched
 * on, what the counter does when stock runs out, how a total is rounded, and
 * which GST scheme the shop is on.
 *
 * Out of `CoreProvider` (roadmap Phase 2), which had them as four pieces of
 * state, four setters, and the same four loads written out wherever the shop
 * could have changed underneath -- on starting, on joining another till's shop,
 * on finishing setup. One `reload` now, and the provider passes the rest on
 * unchanged, so no screen that reads them changes.
 */
export interface ShopRules {
  features: Features
  stockPolicy: StockPolicy
  rounding: Rounding
  taxScheme: TaxScheme
  /** Whether the owner has said which scheme, as against it being the default. */
  taxSchemeAsked: boolean
  reload: () => Promise<void>
  setFeatureFlag: (key: FeatureKey, on: boolean) => Promise<void>
  setStockPolicyTo: (policy: StockPolicy) => Promise<void>
  setRoundingTo: (rule: Rounding) => Promise<void>
  setTaxSchemeTo: (scheme: TaxScheme) => Promise<void>
}

export function useShopRules(db: SqlDriver, user: SessionUser | null): ShopRules {
  const [features, setFeatures] = useState<Features>(FEATURES_OFF)
  const [stockPolicy, setPolicy] = useState<StockPolicy>(STOCK_POLICY_DEFAULT)
  const [rounding, setRound] = useState<Rounding>(ROUNDING_DEFAULT)
  const [taxScheme, setScheme] = useState<TaxScheme>('regular')
  const [taxSchemeAsked, setSchemeAsked] = useState(true)

  async function refreshScheme() {
    setScheme(await loadTaxScheme(db))
    setSchemeAsked(await taxSchemeAnswered(db))
  }

  return {
    features, stockPolicy, rounding, taxScheme, taxSchemeAsked,

    async reload() {
      setFeatures(await loadFeatures(db))
      setPolicy(await loadStockPolicy(db))
      setRound(await loadRounding(db))
      await refreshScheme()
    },

    async setFeatureFlag(key, on) {
      if (!user) return
      await setFeature(db, { actorId: user.id }, key, on)
      setFeatures(await loadFeatures(db))
    },

    async setStockPolicyTo(policy) {
      if (!user) return
      await setStockPolicy(db, { actorId: user.id }, policy)
      setPolicy(await loadStockPolicy(db))
    },

    async setRoundingTo(rule) {
      if (!user) return
      await setRounding(db, { actorId: user.id }, rule)
      setRound(await loadRounding(db))
    },

    async setTaxSchemeTo(scheme) {
      if (!user) return
      await setTaxScheme(db, { actorId: user.id }, scheme)
      await refreshScheme()
    },
  }
}
