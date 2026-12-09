import { type Money, format as fmtMoney, inWords } from '../../money.js'
import { QTY_SCALE, formatQty } from '../../quantity.js'
import type { Block, DocFormat } from '../docFormat.js'
import { rollColumns, STANDARD_RECEIPT, fillTokens, printsBatchLine } from '../docFormat.js'
import { formatRate, savingsOf, type ReceiptDoc, type ReceiptItem } from './doc.js'
import { factsFor, formatDateTime } from '../docText.js'
import { rasterCommand, rollDots } from './raster.js'
import { extraBlock } from '../printBlocks.js'
import { sayer, reword, methodWord, type WordKey } from '../docWords.js'
import {
  INIT, LF, ALIGN_LEFT, ALIGN_CENTER, BOLD_ON, BOLD_OFF, MODE_NORMAL, MODE_BANNER, MODE_TALL,
  MODE_SMALL, CUT, WIDTH, feed, finishRoll, rule, kv, smallColumns, cut, wrap, formatDate,
  signed, type LineDrawer,
} from './escpos.js'

const SNO = 2
const INDENT = SNO + 1

/* Where the logo goes, until the text around it has been folded to ASCII.
   The raster is bytes up to 0xFF, which `forThermal` would turn into `?`. */
const LOGO_MARK = '\x00LOGO\x00'

/** Three equal number columns under the item name, whatever the paper. */
function itemColumn(width: number): number {
  return Math.floor((width - INDENT) / 3)
}

/**
 * The receipt, block by block.
 *
 * There is one builder, not one per format. The format decides which blocks
 * appear and in what order; the blocks themselves are the same code that has
 * always printed them. Two builders kept in step by hand is how the paper and
 * the preview start disagreeing, and the preview is the thing a shopkeeper
 * trusts when deciding whether to change anything.
 *
 * Called with no format, this prints exactly what it printed before formats
 * existed. `receiptFormat.test.ts` asserts that byte for byte.
 */
export function buildReceipt(doc: ReceiptDoc, format: DocFormat = STANDARD_RECEIPT, draw?: LineDrawer): string {
  const width = rollColumns(format.paper)
  const out: string[] = [INIT]

  const say = sayer(format.words, 'roll')
  const own = format.words
  for (const block of format.blocks) {
    if (block.on) out.push(renderBlock(block, doc, width, say, (text) => reword(text, own)))
  }

  out.push(feed(3), CUT)
  // Lines the printer cannot spell -- Tamil -- go as pictures when the app can draw them.
  const roll = finishRoll(out.join(''), { columns: width, dots: rollDots(format.paper) }, draw)
  // split/join, not replace: a raster byte that happens to be `$` would be read as a pattern.
  return roll.split(LOGO_MARK).join(doc.logoRaster ? rasterCommand(doc.logoRaster) : '')
}


const DEFAULT_FOOTER = 'Thank you. Goods once sold are not returnable without this bill.'

/** Whether the document charged tax under any head at all. */
function taxCharged(doc: ReceiptDoc): boolean {
  return doc.cgst > 0 || doc.sgst > 0 || doc.igst > 0 || (doc.cess ?? 0) > 0
}

function renderBlock(
  block: Block, doc: ReceiptDoc, width: number,
  say: (key: WordKey) => string, rewordIt: (text: string) => string,
): string {
  switch (block.kind) {
    case 'shop': {
      const out = [ALIGN_CENTER, MODE_BANNER, cut(doc.shop.name, Math.floor(width / 2)), LF, MODE_NORMAL]
      // Double-width banner, so the name gets half the columns and no more.
      if (doc.shop.address) out.push(wrap(doc.shop.address, width))
      if (doc.shop.phone) out.push(`${say('phone')} ${doc.shop.phone}${LF}`)
      if (doc.shop.gstin) out.push(`${say('gstin')} ${doc.shop.gstin}${LF}`)
      return out.join('')
    }

    case 'title': {
      /* A document that knows what it is outranks the label the shop typed,
         which was typed for its bills — the same precedence the sheet renderer
         uses, so a credit note is not a "Tax Invoice" on one paper and a credit
         note on the other. */
      const given = doc.wording?.title ?? block.opts?.label?.trim()
      if (!given) return ''
      const label = rewordIt(given)

      const out = [ALIGN_CENTER, MODE_TALL, cut(label, Math.floor(width / 2)), LF, MODE_NORMAL]
      // Rule 49. Small print, but print: it is the sentence that makes a Bill
      // of Supply legal rather than a tax invoice missing its tax.
      if (doc.schemeStatement && block.opts?.schemeLine !== false) out.push(MODE_SMALL, wrap(rewordIt(doc.schemeStatement), smallColumns(width)), MODE_NORMAL)
      out.push(ALIGN_LEFT)
      return out.join('')
    }

    case 'meta': {
      /* The time goes beside the date when the line has room for it; on a 58mm
         roll with a long bill number it would wrap, so the date alone stays. */
      const stamp = formatDateTime(doc.postingDate, doc.postedAt)
      const when = doc.docNo.length + stamp.length < width ? stamp : formatDate(doc.postingDate)
      const out = [ALIGN_LEFT, rule('-', width), kv(doc.docNo, when, width)]
      if (doc.customerName) {
        out.push(kv(cut(doc.customerName, Math.floor((width * 2) / 3)), doc.cashier ?? '', width))
      } else if (doc.cashier) {
        out.push(kv('', doc.cashier, width))
      }
      out.push(rule('-', width))
      return out.join('')
    }

    case 'party': {
      if (!doc.customerName) return ''
      return [
        ALIGN_LEFT,
        `${BOLD_ON}${say('customer')}${BOLD_OFF}${LF}`,
        wrap(doc.customerName, width),
        rule('-', width),
      ].join('')
    }

    case 'items': {
      const col = itemColumn(width)
      const out = [
        `${' '.repeat(INDENT)}${cut(say('qty'), col - 1).padStart(col)}${cut(say('rate'), col - 1).padStart(col)}${cut(say('amount'), col - 1).padStart(col)}${LF}`,
        rule('-', width),
      ]
      const mrpSaving = block.opts?.mrpSaving !== false
      const batchLine = printsBatchLine(block.opts, doc.batchesOn)
      doc.items.forEach((item, i) => out.push(itemRows(i, item, width, mrpSaving, batchLine, say)))
      out.push(rule('-', width))
      return out.join('')
    }

    case 'totals': {
      const out = [kv(say('subtotal'), fmtMoney(doc.subtotal), width)]
      if (doc.discount > 0) out.push(kv(say('discount'), `-${fmtMoney(doc.discount)}`, width))
      /* Left off a document that charged no tax and took nothing off, where it
         would be the subtotal again under a heading that claims something the
         document is not allowed to claim -- a bill of supply has no taxable
         value, it has a value. */
      if (taxCharged(doc) || doc.taxableTotal !== doc.subtotal) {
        out.push(kv(say('taxable_value'), fmtMoney(doc.taxableTotal), width))
      }
      if (doc.cgst > 0) out.push(kv(say('cgst'), fmtMoney(doc.cgst), width))
      if (doc.sgst > 0) out.push(kv(say('sgst'), fmtMoney(doc.sgst), width))
      if (doc.igst > 0) out.push(kv(say('igst'), fmtMoney(doc.igst), width))
      if ((doc.cess ?? 0) > 0) out.push(kv(say('cess'), fmtMoney(doc.cess ?? (0 as Money)), width))
      /* Signed, and shown with its sign: "Round off -0.40" says the shop gave
         forty paise up, which is a different sentence from "Round off 0.40". */
      if (doc.roundOff) out.push(kv(say('round_off'), signed(doc.roundOff), width))
      out.push(rule('=', width))
      out.push(MODE_TALL, kv(cut(say('total'), Math.max(1, Math.floor(width / 2) - fmtMoney(doc.grandTotal).length - 1)), fmtMoney(doc.grandTotal), Math.floor(width / 2)), MODE_NORMAL)
      out.push(rule('=', width))
      return out.join('')
    }

    case 'tax_summary': {
      // Deliberately not the same lines as `totals`: this one is the block a
      // shop turns on *instead*, having turned the tax lines off up there.
      if (doc.cgst === 0 && doc.sgst === 0 && doc.igst === 0 && (doc.cess ?? 0) === 0) return ''
      const out = [`${BOLD_ON}${say('tax')}${BOLD_OFF}${LF}`, kv(say('taxable_value'), fmtMoney(doc.taxableTotal), width)]

      /* Rate by rate when the document knows its rates, because a bill carrying
         5% and 18% goods says almost nothing with one CGST figure across both.
         One line per rate and no more: the per-line split a sheet prints has
         nowhere to go in 42 columns, and a roll that runs to a second page is a
         roll the shop stops using. */
      for (const r of doc.rateSummary ?? []) {
        const tax = (r.cgst + r.sgst + r.igst + (r.cess ?? 0)) as Money
        out.push(kv(`${formatRate(r.rateBp)} on ${fmtMoney(r.taxable)}`, fmtMoney(tax), width))
      }

      /* The heads stay, under the rate lines rather than instead of them. Rule
         46(m) wants the amount charged under each head named, and this roll is
         the tax invoice for a counter sale — there is no sheet behind it. */
      if (doc.cgst > 0) out.push(kv(say('cgst'), fmtMoney(doc.cgst), width))
      if (doc.sgst > 0) out.push(kv(say('sgst'), fmtMoney(doc.sgst), width))
      if (doc.igst > 0) out.push(kv(say('igst'), fmtMoney(doc.igst), width))
      if ((doc.cess ?? 0) > 0) out.push(kv(say('cess'), fmtMoney(doc.cess ?? (0 as Money)), width))

      out.push(rule('-', width))
      return out.join('')
    }

    case 'payments':
      return doc.payments.map((p) => {
        const line = kv(methodWord(p.method, say), fmtMoney(p.amount), width)
        /* What was handed over and what went back, when the counter asked:
           the customer checks their change against the paper. */
        if (p.method !== 'cash' || p.tendered == null || p.tendered <= p.amount) return line
        return line
          + kv(`  ${say('cash_received')}`, fmtMoney(p.tendered), width)
          + kv(`  ${say('change')}`, fmtMoney((p.tendered - p.amount) as Money), width)
      }).join('')

    case 'savings': {
      const saved = savingsOf(doc)
      if (saved <= 0) return ''
      const label = block.opts?.label?.trim() || 'You saved'
      return [ALIGN_CENTER, BOLD_ON, cut(`${label} Rs.${fmtMoney(saved)}`, width), BOLD_OFF, LF, ALIGN_LEFT].join('')
    }

    case 'loyalty': {
      if (!doc.pointsEarned) return ''
      const out = [LF, kv(say('points_earned'), String(doc.pointsEarned), width)]
      if (doc.pointsBalance !== undefined) {
        out.push(kv(say('points_balance'), String(doc.pointsBalance), width))
      }
      return out.join('')
    }

    case 'terms':
      return [
        LF, ALIGN_CENTER, MODE_SMALL,
        /* Measured in font B's columns, not font A's. This block is the only
           one that switches the printer to the condensed face, and wrapping it
           against the wide face broke the sentence a third of the way early —
           two ragged lines where one and a bit would do, and the ragged edge
           reads as a centring fault rather than as the wrong ruler. */
        wrap(doc.footer ?? DEFAULT_FOOTER, smallColumns(width)),
        MODE_NORMAL, ALIGN_LEFT,
      ].join('')

    case 'signature':
      return [LF, LF, kv('', '________________', width), kv('', say('signature'), width)].join('')

    case 'space':
      return LF.repeat(Math.min(Math.max(block.opts?.lines ?? 1, 1), 6))

    case 'text': {
      const body = block.opts?.body?.trim()
      if (!body) return ''
      return wrap(fillTokens(body, factsFor(doc)), width)
    }

    case 'amount_in_words':
      return wrap(inWords(doc.grandTotal), width)

    /* The dots, reduced by the app before the document got here. No raster
       is no logo -- none uploaded, or one that could not be read -- and the
       bill prints without it rather than not at all. */
    case 'logo':
      return doc.logoRaster ? [ALIGN_CENTER, LOGO_MARK, ALIGN_LEFT].join('') : ''

    // A feature's own block (`printBlocks.ts`); nothing for one this build does not have.
    default:
      return extraBlock(block.kind)?.roll(doc, width) ?? ''
  }
}

function itemRows(
  index: number, item: ReceiptItem, width = WIDTH, mrpSaving = true, batchLine = true,
  say: (key: WordKey) => string = sayer(null, 'roll'),
): string {
  const sno = String(index + 1).padStart(SNO)
  const col = itemColumn(width)
  const name = cut(item.name, width - INDENT)

  const qtyText = formatQty(item.qty)
  const unit = cut(item.saleUnit, Math.max(1, col - qtyText.length - 1))
  const qty = `${qtyText} ${unit}`.padStart(col)
  const rate = fmtMoney(item.rate).padStart(col)
  const amount = fmtMoney(item.lineTotal).padStart(col)

  let rows = `${sno} ${name}${LF}${' '.repeat(INDENT)}${qty}${rate}${amount}${LF}`

  if (batchLine && item.batch) rows += `${' '.repeat(INDENT)}${cut(item.batch, width - INDENT)}${LF}`

  /* Only against a shelf price. A rate quoted before tax is not comparable with
     an MRP that has the tax in it, and the "saving" would be the tax. */
  if (mrpSaving && item.mrp && item.mrp > item.rate && item.rateIncludesTax !== false) {
    /* The quantity is on the line. It used to be recovered by dividing the line
       total by the rate, which is a different number whenever the line carries a
       discount -- the saving was then understated by the discount, which is the
       opposite of the truth -- and is `Infinity` on a free line, printing
       `Save NaN` on the customer's receipt. Money is never divided by money. */
    const saved = Math.round(((item.mrp - item.rate) * item.qty) / QTY_SCALE)
    const left = `${say('mrp')} ${fmtMoney(item.mrp)}`
    const right = `${say('save')} ${fmtMoney(saved as Money)}`
    const gap = Math.max(1, width - INDENT - left.length - right.length)
    rows += `${' '.repeat(INDENT)}${left}${' '.repeat(gap)}${right}${LF}`
  }

  return rows
}
