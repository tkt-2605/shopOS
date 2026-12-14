import type { HandedOver } from '../../domain/paymentMethods.js'
import type { Money } from '../../money.js'
import type { Qty } from '../../quantity.js'
import type { PriceSource } from '../../domain/pricing.js'
import type { StockShortfall } from '../stock.js'
import type { BillPriceSplit } from './stock.js'
import type { PeriodClosed } from '../books.js'
import type { BelowCostRefusal } from '../belowCost.js'

/*
 * What a bill is asked for with, and what it answers.
 */

/**
 * Rule 46(f)'s threshold, in paise: fifty thousand rupees.
 *
 * Written once, here, because the counter has to warn at the same figure the
 * service refuses at -- a cashier told at ₹50,000 and refused at ₹49,999 would
 * stop trusting either number.
 */
export const RULE_46F_THRESHOLD = 5_000_000 as Money

export type PaymentMethod = HandedOver | 'credit' | 'loyalty'

export interface BillLineInput {
  productId: string
  saleUnit?: string | null
  qty: Qty
  /** A rate the cashier typed. Recorded as a manual override against their name. */
  rateOverride?: Money | null
  /**
   * A rate already resolved for this line, to be kept rather than resolved again.
   *
   * A bill held open must not re-price itself. Without this, saving a draft
   * re-runs the whole resolution chain, so a bill parked past a price list's
   * `valid_to` silently changes what the customer was quoted.
   */
  resolved?: { rate: Money; source: PriceSource; sourceId: string | null; includesTax?: boolean } | null
  discount?: Money
  /**
   * Whether a typed rate has the tax in it. Absent is yes. The counter sends
   * the mode of the line the cashier retyped, so a wholesale line stays a
   * before-tax line when its rate is changed. A resolved rate carries its own
   * answer in `resolved.includesTax`.
   */
  rateIncludesTax?: boolean
  /**
   * The batch this line sells out of (070), when the cashier chose one -- by
   * scanning an item whose batches carry different prices, or from the line.
   * A batch with a price of its own prices the line and puts its MRP on it,
   * and the bill sells out of it first. Absent is the item's own price.
   */
  batchId?: string | null
}

export interface CreateBillInput {
  registerId: string
  sessionId?: string | null
  customerId?: string | null
  lines: BillLineInput[]
  billDiscount?: Money
  postingDate?: string
  notes?: string
  /**
   * The sales order or quotation this bill is fulfilling.
   *
   * Carried on the draft from the moment the cart is loaded, so that it
   * survives the power going out the way the rest of the draft does — and so
   * that the order is marked off by the payment rather than by the loading.
   * Nothing happens to the order until `submitBill`.
   */
  convertedFrom?: string | null
  /**
   * The lines' resolved rates are another document's, already decided -- an
   * amendment carrying its original's. Not checked against today's prices.
   * See `rateNotTheRule` in `price.ts`.
   */
  carriesRates?: boolean
  /**
   * The bill this draft corrects (`amendBill`). Written when the draft is
   * made and never by a save. A correction keeps the date it is given
   * (`postingDate`), where any other bill is dated the day it is paid.
   */
  amendedFrom?: string
  actorId: string
  now?: Date
}

export interface PaymentInput {
  method: PaymentMethod
  amount: Money
  reference?: string
  /**
   * What the customer handed over, on a cash tender (070) -- 500 against a bill
   * of 360. Recorded so the receipt can say what change was given. Only the
   * amount reaches the drawer: the change went straight back out of it. At
   * least the amount, and only on cash; absent is not asked.
   */
  tendered?: Money
}

export interface SubmitBillInput {
  billId: string
  payments: PaymentInput[]
  redeemPoints?: number
  idempotencyKey?: string
  /**
   * The batch the cashier chose for a line, by the line's position (1 first,
   * as `bill_items.idx`). A line not named here comes out of its batches soonest
   * expiry first; see `allocate` in domain/batches.ts.
   */
  batchPicks?: Readonly<Record<number, string>>
  /**
   * Go ahead with lines that sell below cost. Honoured only for a role allowed
   * to (`below_cost`), and recorded when it is; see `services/belowCost.ts`.
   */
  allowBelowCost?: boolean
  actorId: string
  now?: Date
}

export interface BillTotals {
  subtotal: Money
  discount: Money
  taxableTotal: Money
  taxTotal: Money
  grandTotal: Money
}

export type CreateBillResult =
  | ({ ok: true; billId: string; docNo: string; lineCount: number } & BillTotals)
  | { ok: false; code: 'NO_LINES' }
  | { ok: false; code: 'UNKNOWN_PRODUCT'; productId: string }
  | { ok: false; code: 'INVALID_QTY'; productId: string }
  | { ok: false; code: 'DISCOUNT_EXCEEDS_TOTAL'; subtotal: Money; discount: Money }
  | { ok: false; code: 'DISCOUNT_BLOCKED'; productId: string; productName: string }
  /** A discount below zero is a surcharge nobody authorised. */
  | { ok: false; code: 'NEGATIVE_DISCOUNT' }
  /**
   * A line said its rate came from the shop's prices, and the shop's prices
   * say otherwise for that unit, quantity and customer. See `price.ts`.
   */
  | { ok: false; code: 'RATE_NOT_THE_RULE'; productId: string; productName: string; rate: Money; rule: Money }
  /** An item priced at the counter (068), sent at nothing: the amount was never typed. */
  | { ok: false; code: 'OPEN_PRICE_NEEDS_AMOUNT'; productId: string; productName: string }
  /** An item that has colours (`variants.ts`), on a line: the colour is the thing sold. */
  | { ok: false; code: 'PICK_A_VERSION'; productId: string; productName: string }
  /** A correction dated after today. */
  | { ok: false; code: 'DATE_IN_FUTURE' }
  /** A correction dated inside a closed period (`books.ts`). */
  | PeriodClosed

/** Why a bill cannot be edited (`correct.ts`). */
export type AmendBillRefusal =
  | PeriodClosed
  | { ok: false; code: 'DATE_IN_FUTURE' }
  /** Part of it was written off; the write-off is cancelled first. */
  | { ok: false; code: 'HAS_WRITE_OFF' }
  /** Goods were taken back against it; the return is against its lines. */
  | { ok: false; code: 'HAS_RETURNS'; returnCount: number }
  /** Another correction of it has been paid. */
  | { ok: false; code: 'ALREADY_CORRECTED'; docNo: string }
  /** Another correction of it is open at a counter. */
  | { ok: false; code: 'BEING_CORRECTED' }
  /** Part of it -- its stock or its entries in the books -- has not reached this counter yet. */
  | { ok: false; code: 'NOT_ARRIVED' }

export type AmendBillResult = CreateBillResult | AmendBillRefusal

export type SubmitBillResult =
  | {
      ok: true; billId: string; docNo: string; grandTotal: Money
      pointsEarned: number; pointsRedeemed: number; idempotent: boolean
      /**
       * Lines that were sold with nothing on the shelf. Empty on an ordinary
       * sale. Present so the counter can say what it just did and the shop can
       * find the item again on the shortfall report — never a refusal, or the
       * setting would mean nothing.
       */
      shortfalls: StockShortfall[]
      /**
       * The bill this one corrected, now cancelled, and how much of what was
       * already paid on it was set against this one. Absent on a bill that
       * corrects nothing.
       */
      corrected?: { docNo: string; applied: Money; /** Points spent from what the original earned, now spent from what this earned. */ pointsCarried: number }
    }
  | AmendBillRefusal
  | { ok: false; code: 'INSUFFICIENT_STOCK'; shortfalls: StockShortfall[] }
  /** A line wants more than its own price holds while another price has stock: split it (`refusedOnPriceSplit`). */
  | { ok: false; code: 'PRICE_SPLIT'; splits: BillPriceSplit[] }
  /** A line sells for less than it cost (`services/belowCost.ts`). */
  | BelowCostRefusal
  | { ok: false; code: 'CREDIT_LIMIT_EXCEEDED'; limit: Money; projected: Money; excess: Money }
  | { ok: false; code: 'PAYMENT_MISMATCH'; expected: Money; received: Money }
  /**
   * A tender of nothing or less, or one that claims to be points. Points are
   * paid through `redeemPoints`, which checks the customer holds them; a
   * `loyalty` tender would settle the bill with points nobody spent.
   */
  | { ok: false; code: 'INVALID_PAYMENT' }
  | { ok: false; code: 'CREDIT_WITHOUT_CUSTOMER' }
  | { ok: false; code: 'LOYALTY_REJECTED'; reason: string }
  /**
   * The shop has not said which state it is in, and it charges tax.
   *
   * `supplyTypeFor(null, anything)` answers `intra_state`, so with no shop
   * state every sale in the product is taxed as a local one -- CGST and SGST --
   * including a sale to a customer in another state, where the law says IGST.
   * The bill is wrong, the customer's input credit is wrong, and nothing on
   * screen says so. It is refused at submit rather than corrected silently,
   * because there is no honest value to correct it to.
   *
   * One setting, on a screen the shop has already seen, and it is asked for at
   * first run. A till that has been billing has it.
   */
  | { ok: false; code: 'SHOP_STATE_UNSET' }
  /**
   * Rule 46(f): a tax invoice of ₹50,000 or more to somebody not registered
   * must carry their name and address.
   *
   * A required field rather than a stopped till -- the counter puts a name on
   * the bill and carries on. Only under the regular scheme, because it is that
   * rule and no other: Rule 49's bill of supply carries no such threshold, and
   * a guard with no rule behind it is a guard that stops a shop for nothing.
   */
  | { ok: false; code: 'NEEDS_RECIPIENT'; grandTotal: Money; threshold: Money }

export type CancelBillResult =
  | { ok: true; billId: string }
  | PeriodClosed
  | { ok: false; code: 'HAS_RETURNS'; returnCount: number }
  | { ok: false; code: 'HAS_PAYMENTS'; paymentCount: number }
  /** Part of it -- its stock or its entries in the books -- has not reached this counter yet. */
  | { ok: false; code: 'NOT_ARRIVED' }
