import type { ReactNode } from 'react'
import type { Batches, Features, StockPolicy } from '@shopos/core'
import type { CartLine } from '../../../core/useBillTabs'
import type { ShortLine } from '../cart'

/** What a slot under a bill line is given, and what it is (`lineSlots.tsx`). */
export interface LineSlotContext {
  line: CartLine
  features: Features
  stockPolicy: StockPolicy
  short: ReadonlyMap<string, ShortLine>
  onEdit: (key: string, change: (line: CartLine) => CartLine) => void
  /** Lines that must be split by price before Pay, by key (`usePriceSplits`). */
  splits?: ReadonlyMap<string, Batches.PriceSplit>
  onSplit?: (key: string) => void
}

export interface LineSlot {
  key: string
  shows: (ctx: LineSlotContext) => boolean
  render: (ctx: LineSlotContext) => ReactNode
}
