import type { ReceiptDoc } from './receipt/doc.js'

/**
 * Blocks a feature adds to the printed bill, in one registry.
 *
 * The sixteen standard blocks (`docFormat.ts`) are a closed list, each written
 * out in the sheet's renderer and the roll's. A feature that prints something
 * of its own -- a due date, a free-quantity line, a warranty note -- registers
 * a block here instead of editing those two switches and the designer's
 * labels: what it is called, what turning it off costs, whether a format that
 * has never heard of it gets it on or off, and how it prints on a sheet and on
 * a roll (roadmap Phase 2, "slots in printing").
 *
 * A kind is `x.<name>`, so it can never take a standard block's name. A stored
 * format can name a block whose feature this build does not have; it prints
 * nothing and the designer shows its name, rather than the format failing.
 *
 * What it prints comes from the receipt document: a feature that needs a fact
 * on paper adds it there, optionally, as its own field.
 */

export type ExtraBlockKind = `x.${string}`

export interface PrintBlockDef {
  kind: ExtraBlockKind
  /** The switch's name in the designer. */
  label: string
  /** One line under the switch, saying what turning it off costs. */
  note?: string
  /** Whether a format that has never mentioned this block gets it switched on. */
  on: boolean
  /** The standard block it sits after in a format that has never mentioned it. */
  after: string
  /** The sheet's HTML, or '' for nothing on this document. Text in it must be escaped. */
  sheet: (doc: ReceiptDoc) => string
  /** The roll's text, `width` characters wide, or '' for nothing. */
  roll: (doc: ReceiptDoc, width: number) => string
}

const defs = new Map<string, PrintBlockDef>()

export function printBlock(def: PrintBlockDef): void {
  if (!/^x\.[a-z][a-z0-9_]*$/.test(def.kind)) throw new Error(`a print block is named x.<lowercase>, not ${def.kind}`)
  defs.set(def.kind, def)
}

export function extraBlock(kind: string): PrintBlockDef | null {
  return defs.get(kind) ?? null
}

export function extraBlocks(): readonly PrintBlockDef[] {
  return [...defs.values()]
}

/** For a test: takes a registered block out again. */
export function forgetPrintBlock(kind: string): void {
  defs.delete(kind)
}
