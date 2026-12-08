import { COMPOSITION_STATEMENT } from './taxScheme.js'
import { BILL_WORDING } from './wording.js'
import { methodName } from './paymentMethods.js'

/**
 * Every fixed word a printed bill carries, so a shop can say it its own way.
 *
 * "Subtotal", "TOTAL", "Ph:", the Rule 49 sentence: each one used to be typed
 * into a renderer. Here each has a key, the words the product prints when the
 * shop has said nothing, and the block it belongs to, which is how the designer
 * lists them. A format keeps the shop's own as `words`, key to text.
 *
 * Blank is never printed. A word left empty prints the standard one, so a line
 * the law requires -- the composition statement, the title -- can be reworded
 * (into Tamil, or the shop's own phrasing) but never removed by clearing a box.
 * A line the shop does not want at all is a block switched off, not a word.
 *
 * Pure and a leaf but for two constants.
 */

export type WordKey =
  | 'phone' | 'gstin'
  | 'title.tax_invoice' | 'title.bill_of_supply' | 'title.invoice' | 'composition'
  | 'doc_no' | 'date' | 'place_of_supply' | 'reverse_charge' | 'billed_by'
  | 'customer' | 'billed_to'
  | 'item' | 'hsn' | 'qty' | 'rate' | 'rate_before_tax' | 'taxable' | 'gst' | 'amount' | 'mrp' | 'save'
  | 'subtotal' | 'discount' | 'taxable_value' | 'cgst' | 'sgst' | 'igst' | 'cess' | 'round_off' | 'total'
  | 'tax' | 'total_tax'
  | 'cash' | 'upi' | 'card' | 'cheque' | 'neft' | 'credit' | 'cash_received' | 'change'
  | 'points_earned' | 'points_balance'
  | 'amount_in_words'
  | 'sign_for' | 'signatory' | 'signature'

export type Words = Partial<Record<WordKey, string>>

export interface WordDef {
  key: WordKey
  /** The block it prints in, as the designer groups it. */
  block: string
  /** What prints on a sheet when the shop has said nothing. */
  standard: string
  /** What prints on a roll, when that differs from the sheet's. */
  roll?: string
  /** Which papers print it at all. */
  on: 'both' | 'roll' | 'sheet'
  /** Why it is there, when that is worth knowing before changing it. */
  note?: string
}

export const WORDS: readonly WordDef[] = [
  { key: 'phone', block: 'shop', standard: 'Phone', roll: 'Ph:', on: 'both' },
  { key: 'gstin', block: 'shop', standard: 'GSTIN', roll: 'GSTIN:', on: 'both' },

  { key: 'title.tax_invoice', block: 'title', standard: 'Tax Invoice', on: 'both',
    note: 'The heading on a bill when the shop is on the regular GST scheme. Rule 46 asks for the words "Tax Invoice".' },
  { key: 'title.bill_of_supply', block: 'title', standard: 'Bill of Supply', on: 'both',
    note: 'The heading on a composition dealer\'s bill. Rule 49 asks for the words "Bill of Supply".' },
  { key: 'title.invoice', block: 'title', standard: 'Invoice', on: 'both',
    note: 'The heading on a bill from a shop that is not registered for GST.' },
  { key: 'composition', block: 'title', standard: COMPOSITION_STATEMENT, on: 'both',
    note: 'Printed under the heading on every composition dealer\'s bill. Rule 49 requires this sentence; '
      + 'reword it if you must, but keep what it says. Left blank, the words of the rule print.' },

  { key: 'doc_no', block: 'meta', standard: BILL_WORDING.docNo, on: 'sheet' },
  { key: 'date', block: 'meta', standard: 'Date', on: 'sheet' },
  { key: 'place_of_supply', block: 'meta', standard: 'Place of supply', on: 'sheet' },
  { key: 'reverse_charge', block: 'meta', standard: 'Reverse charge', on: 'sheet' },
  { key: 'billed_by', block: 'meta', standard: BILL_WORDING.by, on: 'sheet' },

  { key: 'customer', block: 'party', standard: 'Customer', on: 'roll' },
  { key: 'billed_to', block: 'party', standard: BILL_WORDING.party, on: 'sheet' },

  { key: 'item', block: 'items', standard: 'Item', on: 'sheet' },
  { key: 'hsn', block: 'items', standard: 'HSN', on: 'sheet' },
  { key: 'qty', block: 'items', standard: 'Qty', on: 'both' },
  { key: 'rate', block: 'items', standard: 'Rate', on: 'both' },
  { key: 'rate_before_tax', block: 'items', standard: 'Rate before tax', on: 'sheet' },
  { key: 'taxable', block: 'items', standard: 'Taxable', on: 'sheet' },
  { key: 'gst', block: 'items', standard: 'GST', on: 'sheet' },
  { key: 'amount', block: 'items', standard: 'Amount', on: 'both' },
  { key: 'mrp', block: 'items', standard: 'MRP', on: 'roll' },
  { key: 'save', block: 'items', standard: 'Save', on: 'roll' },

  { key: 'subtotal', block: 'totals', standard: 'Subtotal', on: 'both' },
  { key: 'discount', block: 'totals', standard: 'Discount', on: 'both' },
  { key: 'taxable_value', block: 'totals', standard: 'Taxable value', on: 'both' },
  { key: 'cgst', block: 'totals', standard: 'CGST', on: 'both' },
  { key: 'sgst', block: 'totals', standard: 'SGST', on: 'both' },
  { key: 'igst', block: 'totals', standard: 'IGST', on: 'both' },
  { key: 'cess', block: 'totals', standard: 'Cess', on: 'both' },
  { key: 'round_off', block: 'totals', standard: 'Round off', on: 'both' },
  { key: 'total', block: 'totals', standard: 'Total', roll: 'TOTAL', on: 'both' },

  { key: 'tax', block: 'tax_summary', standard: 'Tax', on: 'roll' },
  { key: 'total_tax', block: 'tax_summary', standard: 'Total tax', on: 'sheet' },

  { key: 'cash', block: 'payments', standard: 'Cash', on: 'both' },
  { key: 'upi', block: 'payments', standard: 'UPI', on: 'both' },
  { key: 'card', block: 'payments', standard: 'Card', on: 'both' },
  { key: 'cheque', block: 'payments', standard: 'Cheque', on: 'both' },
  { key: 'neft', block: 'payments', standard: 'Bank transfer', on: 'both' },
  { key: 'credit', block: 'payments', standard: 'Credit', on: 'both' },
  { key: 'cash_received', block: 'payments', standard: 'Cash received', on: 'roll' },
  { key: 'change', block: 'payments', standard: 'Change', on: 'roll' },

  { key: 'points_earned', block: 'loyalty', standard: 'Points earned', on: 'both' },
  { key: 'points_balance', block: 'loyalty', standard: 'balance', roll: 'Points balance', on: 'both' },

  { key: 'amount_in_words', block: 'amount_in_words', standard: 'Amount in words', on: 'sheet' },

  { key: 'sign_for', block: 'signature', standard: 'For', on: 'sheet' },
  { key: 'signatory', block: 'signature', standard: 'Authorised signatory', on: 'sheet' },
  { key: 'signature', block: 'signature', standard: 'Signature', on: 'roll' },
]

const BY_KEY = new Map(WORDS.map((w) => [w.key, w]))

/** The longest a word may be: a heading, not a paragraph. The statement is the one long line. */
export const WORD_MAX = 120

export type Paper = 'roll' | 'sheet'

/** The standard words for one key on one paper. */
export function standardWord(key: WordKey, paper: Paper): string {
  const def = BY_KEY.get(key)!
  return paper === 'roll' ? def.roll ?? def.standard : def.standard
}

/** The words a paper prints, given what the shop has said. */
export function wordsOn(paper: Paper) {
  return WORDS.filter((w) => w.on === 'both' || w.on === paper)
}

/**
 * What one format says, as a lookup. `say('total')` is the shop's word, or the
 * standard one when it gave none or gave blank.
 */
export function sayer(own: Words | null | undefined, paper: Paper): (key: WordKey) => string {
  return (key) => own?.[key]?.trim() || standardWord(key, paper)
}

/**
 * A word that arrives already chosen -- the title the tax scheme gives a bill,
 * the Rule 49 sentence, "Billed to" -- put through the shop's own, when the
 * shop has reworded the standard it matches. Anything else (a quotation's
 * title) is left as it came.
 */
export function reword(text: string, own: Words | null | undefined): string {
  for (const def of WORDS) {
    if (def.standard !== text && def.roll !== text) continue
    const mine = own?.[def.key]?.trim()
    if (mine) return mine
  }
  return text
}

/** Only known keys, trimmed, under the limit; blanks dropped. What is stored. */
export function cleanWords(own: Record<string, unknown> | null | undefined): Words {
  const out: Words = {}
  for (const [key, value] of Object.entries(own ?? {})) {
    if (!BY_KEY.has(key as WordKey) || typeof value !== 'string') continue
    const text = value.trim().slice(0, WORD_MAX)
    if (text !== '') out[key as WordKey] = text
  }
  return out
}

const SAID: readonly string[] = ['cash', 'upi', 'card', 'cheque', 'neft', 'credit']

/** A payment method's word: the shop's own for the ones it can reword, the method's name for the rest. */
export function methodWord(method: string, say: (key: WordKey) => string): string {
  return SAID.includes(method) ? say(method as WordKey) : methodName(method)
}
