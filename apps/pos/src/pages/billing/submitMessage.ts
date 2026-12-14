import { Money, Quantity, periodClosedMessage, type AmendBillRefusal, type SubmitBillResult } from '@shopos/core'
import { belowCostLines, belowCostMessage } from '../../ui/belowCost'

/** What the cashier is told when a bill cannot be taken, and what to do about it. */
export function submitMessage(result: Extract<SubmitBillResult, { ok: false }>): string {
  switch (result.code) {
    case 'INSUFFICIENT_STOCK': {
      const first = result.shortfalls[0]
      // This shop has chosen to refuse. Said with the way out, because a cashier
      // who cannot sell the item in the customer's hand needs to know it is a
      // setting and not a fault.
      const how = ' This shop refuses sales below the count — an owner can change that in Settings.'
      return first
        ? `Not enough stock: ${first.productName} has ${Quantity.formatQty(first.available)}, needs ${Quantity.formatQty(first.required)}.${how}`
        : `Not enough stock.${how}`
    }
    case 'PRICE_SPLIT': {
      // The line names the split and carries the button; this is for a bill that got here anyway.
      const first = result.splits[0]
      return first
        ? `${first.productName}: only ${Quantity.formatQty(first.available)} are at this line’s price, and the rest of the `
          + `${Quantity.formatQty(first.wanted)} are at another. Press “Split by price” on the line.`
        : 'A line is at more than one price on the shelf. Press “Split by price” on the line.'
    }
    case 'CREDIT_LIMIT_EXCEEDED':
      if (result.limit === 0) return 'This customer is not given credit. Take the full amount, or give them a credit limit under Customers.'
      /* Checked against what this till knows. Two tills apart can each give
         credit up to the limit, so the shop's figure may already be higher. */
      return `Over the credit limit by ${Money.formatWithSymbol(result.excess)}, going by what this till knows. `
        + 'Take a payment first or reduce the bill.'
    case 'PAYMENT_MISMATCH':
      return 'The payment does not match the bill total.'
    case 'INVALID_PAYMENT':
      return 'A payment has to be more than zero.'
    case 'CREDIT_WITHOUT_CUSTOMER':
      return 'Choose a customer before billing to credit.'
    case 'LOYALTY_REJECTED':
      return `Points could not be redeemed: ${result.reason}.`
    case 'SHOP_STATE_UNSET':
      /* The setting decides CGST+SGST against IGST on every bill, and with it
         unset every sale is taxed as a local one — including one to another
         state. Said as a thing to go and do, with where. */
      return 'This shop has not said which state it is in, and that decides the tax on every bill. '
        + 'Settings → Shop → State.'
    case 'NEEDS_RECIPIENT':
      // Rule 46(f). A required field, not a stopped till: put a name on it.
      return `A bill of ${Money.formatWithSymbol(result.threshold)} or more has to carry the customer’s `
        + `name and address — this one is ${Money.formatWithSymbol(result.grandTotal)}. `
        + 'Choose a customer, or add them, and take the payment again.'
    case 'BELOW_COST':
      // Reached by somebody who may not go ahead, or who said no; see `ui/belowCost.ts`.
      return result.mayAllow
        ? `Not taken: ${belowCostLines(result.lines)}. Take the discount off, or go ahead when asked.`
        : belowCostMessage(result)
    case 'PERIOD_CLOSED':
    case 'DATE_IN_FUTURE':
    case 'HAS_RETURNS':
    case 'HAS_WRITE_OFF':
    case 'ALREADY_CORRECTED':
    case 'BEING_CORRECTED':
      return correctionMessage(result)
    default:
      return 'The bill could not be completed.'
  }
}

const CORRECTION_CODES: ReadonlySet<string> = new Set([
  'PERIOD_CLOSED', 'DATE_IN_FUTURE', 'HAS_RETURNS', 'HAS_WRITE_OFF', 'ALREADY_CORRECTED', 'BEING_CORRECTED',
  'NOT_ARRIVED',
])

/** A bill only partly synced to this counter: said alike for an edit and a cancel. */
export const NOT_ARRIVED_MESSAGE = 'This bill has not fully reached this counter from the others yet. '
  + 'Sync, then try again.'

/** Whether a refusal is one of the reasons a bill cannot be edited. */
export function isCorrectionRefusal(result: { ok: false; code: string }): result is AmendBillRefusal {
  return CORRECTION_CODES.has(result.code)
}

/** Why a bill cannot be edited, or its correction issued. */
export function correctionMessage(result: AmendBillRefusal): string {
  switch (result.code) {
    case 'PERIOD_CLOSED':
      return periodClosedMessage(result.closedThrough)
    case 'DATE_IN_FUTURE':
      return 'A corrected bill cannot be dated after today. Choose today or an earlier date.'
    case 'HAS_RETURNS':
      return 'Goods were taken back against this bill, so it cannot be edited. Cancel the return first, '
        + 'or take the rest back as a return.'
    case 'HAS_WRITE_OFF':
      return 'Part of this bill was written off, so it cannot be edited. Cancel the write-off on the customer’s '
        + 'account under Credit first, then edit the bill.'
    case 'ALREADY_CORRECTED':
      return `This bill has already been corrected, by ${result.docNo}. Edit that one instead.`
    case 'BEING_CORRECTED':
      return 'A correction of this bill is already open at a counter. Finish it there, or close that tab.'
    case 'NOT_ARRIVED':
      return NOT_ARRIVED_MESSAGE
  }
}

/** Why the bill on screen never became a draft, by the code its save came back with. */
export function unsavedMessage(reason: string): string {
  switch (reason) {
    case 'RATE_NOT_THE_RULE':
      return 'A rate on screen is not the shop’s price for that line’s unit and quantity, so the bill was not '
        + 'saved. Change the line’s quantity or unit again to reprice it, or type the rate.'
    case 'OPEN_PRICE_NEEDS_AMOUNT':
      return 'A loose item on the bill has no amount. Type what the customer pays for it in its rate box.'
    case 'PICK_A_VERSION':
      return 'An item on the bill has variants now. Take its line off and scan it again to pick the variant.'
    case 'DATE_IN_FUTURE':
      return 'A corrected bill cannot be dated after today. Change its date to today or earlier.'
    case 'PERIOD_CLOSED':
      return 'The date on this corrected bill is inside a period whose books are closed. Change its date.'
    default:
      return 'The bill on screen could not be saved, so it cannot be taken yet. Check the lines and try again.'
  }
}
