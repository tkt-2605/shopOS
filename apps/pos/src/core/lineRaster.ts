import { Receipt } from '@shopos/core'

type Raster = Receipt.Raster
type DrawRequest = Receipt.DrawRequest

/**
 * A roll line the printer cannot spell -- Tamil -- drawn as the dots it prints.
 *
 * Core decides which lines and says how each was laid out; this draws them,
 * because it needs a canvas and a font that has Tamil. Windows has had Nirmala
 * UI since 8.1, and Latha before it, so no font ships with the app.
 *
 * Each run of words is put at the column the printer would have put it at, so
 * a Tamil item name with the amount padded out to the right edge keeps the
 * amount where the other lines have theirs. A run drawn wider than its columns
 * is squeezed to fit rather than run into the next.
 *
 * Null when there is no canvas, and core then folds the line as before: a bill
 * always prints.
 */

/* Dots, at the printer's 203 dpi. A text line of font A is 24 dots of
   character in about 34 of line; Tamil's vowel signs reach above and below,
   so the picture takes the whole line pitch and the letters most of it. */
const NORMAL = { height: 34, px: 25 }
const SMALL = { height: 26, px: 19 }
const DOUBLE = { height: 68, px: 48 }

const FONTS = '"Nirmala UI", "Latha", "Noto Sans Tamil", "Arial Unicode MS", sans-serif'

let canvas: HTMLCanvasElement | null = null

export function drawLine(line: DrawRequest): Raster | null {
  if (typeof document === 'undefined') return null
  const size = line.banner || line.tall ? DOUBLE : line.small ? SMALL : NORMAL
  canvas ??= document.createElement('canvas')
  canvas.width = line.dots
  canvas.height = size.height
  const ctx = canvas.getContext('2d')
  if (!ctx) return null

  ctx.fillStyle = '#fff'
  ctx.fillRect(0, 0, line.dots, size.height)
  ctx.fillStyle = '#000'
  ctx.textBaseline = 'middle'
  ctx.font = `${line.bold || line.banner ? 'bold ' : ''}${size.px}px ${FONTS}`
  const middle = size.height / 2
  const cell = line.dots / line.columns

  if (line.align === 'left') {
    for (const run of runs(line.text, line.columns)) {
      const room = (run.next - run.start) * cell
      ctx.fillText(run.text, run.start * cell, middle, Math.max(cell, room - cell / 2))
    }
  } else {
    // Centred or right: by the width it really draws at, which is not its character count.
    const text = line.text.trim()
    const width = Math.min(ctx.measureText(text).width, line.dots)
    const x = line.align === 'centre' ? (line.dots - width) / 2 : line.dots - width
    ctx.fillText(text, x, middle, line.dots)
  }

  // A little darker than half-grey, so thin Tamil strokes do not break up on a thermal head.
  const raster = Receipt.rasterize(ctx.getImageData(0, 0, line.dots, size.height).data, line.dots, size.height, 160)
  return Receipt.isBlank(raster) ? null : raster
}

/**
 * The line's words as the printer would place them: each run of text between
 * wide gaps, with the column it starts at and the column the next one starts
 * at. A single space stays inside a run -- it is a space between words, not
 * padding -- so "பால் பாக்கெட்" is drawn as one phrase.
 */
function runs(text: string, columns: number): { text: string; start: number; next: number }[] {
  const out: { text: string; start: number; next: number }[] = []
  const re = /\S+(?: \S+)*/g
  for (let m = re.exec(text); m; m = re.exec(text)) out.push({ text: m[0], start: m.index, next: 0 })
  out.forEach((r, i) => { r.next = out[i + 1]?.start ?? Math.max(text.length, r.start + r.text.length) })
  // The last run may use the rest of the paper, and no more.
  const last = out[out.length - 1]
  if (last) last.next = Math.max(columns, last.start + 1)
  return out
}
