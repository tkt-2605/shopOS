import type { SqlDriver } from '../../db/driver.js'
import type { Money } from '../../money.js'
import { checkCreditLimit, totalOutstanding } from '../../domain/credit.js'
import { chargesTax } from '../../domain/taxScheme.js'
import { isStateCode } from '../../domain/states.js'
import { loadStockPolicy, loadTaxScheme } from '../features.js'
import { getSetting } from '../settings.js'
import { billingCustomer } from './load.js'
import { loadOpenBills } from '../payments/outstanding.js'
import { RULE_46F_THRESHOLD, type SubmitBillResult } from './types.js'
import { priceSplitsFor, shortfallsOf, type BillStockLine } from './stock.js'
import type { StockShortfall } from '../stock.js'
import type { Qty } from '../../quantity.js'
import { soldPerBase } from '../../domain/costFloor.js'
import { belowCostRefusal } from '../belowCost.js'
export { assertCounterIsMine } from '../registers/claims.js'

/*
 * What stops a bill being issued, asked before anything is written.
 *
 * Each answers null when the bill may go ahead, or the refusal `submitBill`
 * returns as it stands. Kept apart from the submit itself so the order it asks
 * them in reads as a list, and so each can be read without the transaction
 * around it.
 */

type Refusal = Extract<SubmitBillResult, { ok: false }>

/**
 * The two guards a tax invoice has and a bill of supply does not.
 *
 * Both are here and not in `createBill`, so a cart can always be built: a
 * cashier scanning items must never be stopped halfway by a settings problem
 * they cannot fix with a customer in front of them. They bite at the moment the
 * document is issued, which is the moment either of them starts to matter.
 */
export async function refusedAsInvoice(
  db: SqlDriver,
  bill: { grandTotal: Money; customerId: string | null },
): Promise<Refusal | null> {
  const scheme = await loadTaxScheme(db)
  if (chargesTax(scheme)) {
    if (!isStateCode(await getSetting(db, 'shop_state_code'))) {
      return { ok: false, code: 'SHOP_STATE_UNSET' }
    }
    if (bill.grandTotal >= RULE_46F_THRESHOLD && bill.customerId === null) {
      return {
        ok: false, code: 'NEEDS_RECIPIENT',
        grandTotal: bill.grandTotal, threshold: RULE_46F_THRESHOLD,
      }
    }
  }
  return null
}

/** Whether the credit on this bill takes the customer past what they are allowed. */
export async function refusedOnCredit(
  db: SqlDriver,
  customerId: string,
  creditTotal: Money,
): Promise<Refusal | null> {
  const customer = await billingCustomer(db, customerId)
  const outstanding = totalOutstanding(await loadOpenBills(db, customerId))
  const check = checkCreditLimit({
    creditLimit: customer.creditLimit,
    enforcement: customer.creditEnforcement,
    currentOutstanding: outstanding,
    additionalCredit: creditTotal,
  })
  if (!check.allowed) {
    return { ok: false, code: 'CREDIT_LIMIT_EXCEEDED', limit: check.limit, projected: check.projected, excess: check.excess }
  }
  return null
}

/**
 * The lines the shelf cannot cover, and whether that refuses the sale.
 *
 * The check is the same under every policy; what changes is who it binds.
 * Under `block` a short line refuses the sale. Otherwise the sale goes through
 * and the shortfall is reported back on the result, so the counter can say
 * what happened and the shortfall report can pick it up afterwards.
 */
export async function shelfFor(
  db: SqlDriver,
  lines: readonly BillStockLine[],
): Promise<{ refusal: Refusal | null; shortfalls: StockShortfall[] }> {
  const shortfalls = await shortfallsOf(db, lines)
  if (shortfalls.length > 0 && await loadStockPolicy(db) === 'block') {
    return { refusal: { ok: false, code: 'INSUFFICIENT_STOCK', shortfalls }, shortfalls }
  }
  return { refusal: null, shortfalls }
}

/**
 * Whether a line would sell packs printed at one price for another (070).
 *
 * A line is priced once; the packs it takes must be the ones at that price. A
 * line that wants more than its price holds while another price has stock is
 * refused until the counter splits it -- 138 at ₹10 and 50 at ₹12, not 188 at
 * ₹10 (till 1, 14 Dec). Under every stock policy: this is about the price,
 * not the shelf running out.
 */
export async function refusedOnPriceSplit(
  db: SqlDriver,
  lines: readonly BillStockLine[],
  batchPicks: Readonly<Record<number, string>> | undefined,
  today: string,
): Promise<Refusal | null> {
  const splits = await priceSplitsFor(db, lines, batchPicks, today)
  return splits.length > 0 ? { ok: false, code: 'PRICE_SPLIT', splits } : null
}

/**
 * Whether any line sells for less than it cost, after every discount on it
 * and its share of the bill's. Asked at submit, when the price is final, so a
 * discount typed after the last item went in is counted too. See
 * `services/belowCost.ts`; an allowed one is recorded against the bill.
 */
export async function refusedBelowCost(
  db: SqlDriver,
  bill: { id: string; actorId: string; allow: boolean },
  lines: readonly { productId: string; productName: string; taxableValue: Money; baseQty: Qty }[],
): Promise<Refusal | null> {
  return belowCostRefusal(
    db,
    { actorId: bill.actorId },
    lines.map((l) => ({ productId: l.productId, name: l.productName, perBase: soldPerBase(l.taxableValue, l.baseQty) ?? (0 as Money) })),
    { allow: bill.allow, entity: 'bills', entityId: bill.id },
  )
}
