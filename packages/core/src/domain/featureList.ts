/**
 * Every feature a shop can have or not, in one list, and the packs a shop
 * starts from.
 *
 * Before this, three lists that did not know about each other: the shop's own
 * switches (`services/features.ts`), what a licence add-on sells
 * (`ADD_ONS`, `domain/licence.ts`), and what a plan unlocks (`GATED`). A shop
 * asking "what can this do for me" had no one place to be answered from, and a
 * new feature had no one place to be added to (roadmap Phase 2).
 *
 * A **pack** is a starting point, not a cage: choosing Wholesale switches on
 * what a wholesaler usually wants, and every switch can still be changed by
 * hand afterwards -- the shop is then "custom". A new shop starts Simple, with
 * everything optional off, because a box a worker can get wrong is worse than
 * a box that is not there.
 *
 * Pure, so a screen, the portal and a test can all read it. The guard test
 * (`featureList.test.ts`) holds it to the switches and gates that exist.
 */

export type FeaturePack = 'simple' | 'retail' | 'wholesale' | 'pharmacy' | 'construction'

export const FEATURE_PACKS: readonly { id: FeaturePack; name: string; says: string }[] = [
  { id: 'simple', name: 'Simple', says: 'Bills, stock and customers, with nothing extra to fill in. Where every new shop starts.' },
  { id: 'retail', name: 'Retail', says: 'A counter that scans: several barcodes per item, one item per barcode, one customer per phone.' },
  { id: 'wholesale', name: 'Wholesale', says: 'Cheaper by the quantity, box prices and MRP, several barcodes per item.' },
  { id: 'pharmacy', name: 'Pharmacy', says: 'Batch numbers and expiry dates, box prices and MRP, one item per barcode.' },
  { id: 'construction', name: 'Construction', says: 'Cheaper by the quantity and box prices, for material sold by the bag, the load and the piece.' },
]

/** The shop's own switches: the keys of `Features` in `services/features.ts`. */
export type SwitchKey = 'multiBarcode' | 'uniqueBarcode' | 'tieredPricing' | 'unitPrices' | 'batchExpiry' | 'uniquePhone'

export type FeatureDef =
  /** The shop turns it on or off in Settings, Features. */
  | { kind: 'switch'; key: SwitchKey; name: string; packs: readonly FeaturePack[] }
  /** Sold on its own, as a licence add-on (`ADD_ONS`). */
  | { kind: 'addon'; key: 'onlineOrders'; name: string }
  /** Comes with a plan (`GATED`): several counters with Business, the cloud ones with Cloud. */
  | { kind: 'plan'; key: 'multiTill' | 'cloudPeer' | 'phoneView' | 'diagnosticsUpload' | 'branches'; name: string; plan: string }

export const FEATURE_LIST: readonly FeatureDef[] = [
  { kind: 'switch', key: 'multiBarcode', name: 'Several barcodes for one item', packs: ['retail', 'wholesale'] },
  { kind: 'switch', key: 'uniqueBarcode', name: 'One item per barcode', packs: ['retail', 'pharmacy'] },
  { kind: 'switch', key: 'tieredPricing', name: 'Cheaper by the quantity', packs: ['wholesale', 'construction'] },
  { kind: 'switch', key: 'unitPrices', name: 'Box prices and MRP', packs: ['wholesale', 'pharmacy', 'construction'] },
  { kind: 'switch', key: 'batchExpiry', name: 'Batch numbers and expiry dates', packs: ['pharmacy'] },
  { kind: 'switch', key: 'uniquePhone', name: 'One customer per phone number', packs: ['retail', 'wholesale', 'pharmacy'] },
  { kind: 'addon', key: 'onlineOrders', name: 'Online shop and orders, with the phone app' },
  { kind: 'plan', key: 'multiTill', name: 'More than one counter', plan: 'Business or Cloud' },
  { kind: 'plan', key: 'cloudPeer', name: 'The main till in the cloud', plan: 'Cloud' },
  { kind: 'plan', key: 'phoneView', name: 'The shop on the owner’s phone', plan: 'Cloud' },
  { kind: 'plan', key: 'diagnosticsUpload', name: 'The shop’s data sent to support on request', plan: 'Cloud' },
  { kind: 'plan', key: 'branches', name: 'Several branches', plan: 'Branches' },
]

const SWITCHES = FEATURE_LIST.filter((f): f is Extract<FeatureDef, { kind: 'switch' }> => f.kind === 'switch')

/** Every switch as the pack sets it. */
export function packSwitches(pack: FeaturePack): Record<SwitchKey, boolean> {
  return Object.fromEntries(SWITCHES.map((f) => [f.key, f.packs.includes(pack)])) as Record<SwitchKey, boolean>
}

/** Which pack the switches match exactly, or `custom` when they match none. */
export function packOf(switches: Readonly<Record<SwitchKey, boolean>>): FeaturePack | 'custom' {
  for (const { id } of FEATURE_PACKS) {
    const want = packSwitches(id)
    if (SWITCHES.every((f) => Boolean(switches[f.key]) === want[f.key])) return id
  }
  return 'custom'
}
