/**
 * The ways to pay the product ships with (095), by the id their rows carry.
 *
 * The rows are the truth -- `payment_methods`, with the account each posts to
 * -- and a shop may add more. These are the ones the code knows by name: the
 * buttons at the counter, the types services take, and the words a statement
 * prints when a row's own name is not to hand.
 */

/** Money that changes hands, as opposed to the khata, points or an adjustment. */
export const HANDED_OVER = ['cash', 'upi', 'card', 'cheque', 'neft'] as const
export type HandedOver = (typeof HANDED_OVER)[number]

const NAMES: Record<string, string> = {
  cash: 'Cash', upi: 'UPI', card: 'Card', cheque: 'Cheque', neft: 'Bank transfer',
  credit: 'Credit', loyalty: 'Points', adjustment: 'Adjustment',
}

/** What a method is called on screen and paper: the built-in name, or the id title-cased. */
export function methodName(id: string): string {
  return NAMES[id] ?? id.charAt(0).toUpperCase() + id.slice(1)
}

export function isHandedOver(id: string): id is HandedOver {
  return (HANDED_OVER as readonly string[]).includes(id)
}
