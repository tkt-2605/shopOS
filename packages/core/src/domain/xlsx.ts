/**
 * The first sheet of an Excel workbook (`.xlsx`), as rows of text.
 *
 * Why this exists: a shopkeeper whose items are in Tamil saved their sheet
 * with Excel's ordinary "CSV (Comma delimited)", which is written in the
 * Windows code page. That code page has no Tamil letters, so Excel itself
 * wrote `?` for every one, and the import brought in items called "????".
 * Nothing reading that file afterwards can get the letters back. Reading the
 * workbook the shop already has avoids the save-as step and the loss with it:
 * an `.xlsx` always holds its text as UTF-8.
 *
 * An `.xlsx` is a zip of XML files. This reads only what a sheet of items,
 * customers or prices needs: the cells' values, shared strings, inline
 * strings, numbers as Excel shows them, and dates in date-formatted cells as
 * `YYYY-MM-DD`. Formulas are read as the value Excel last saved for them.
 *
 * No dependency: unzipping is the platform's own `DecompressionStream`, which
 * the till's webview and Node both have.
 */

import { decodeSpreadsheet } from './plainText.js'

const ZIP_LOCAL = 0x04034b50
const ZIP_CENTRAL = 0x02014b50
const ZIP_END = 0x06054b50

/** Whether these bytes are a zip, which is what every `.xlsx` is. */
export function isZip(bytes: Uint8Array): boolean {
  return bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4B && bytes[2] === 0x03 && bytes[3] === 0x04
}

interface Entry { method: number; size: number; offset: number }

function entries(bytes: Uint8Array): Map<string, Entry> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let end = -1
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 22 - 0xFFFF); i -= 1) {
    if (view.getUint32(i, true) === ZIP_END) { end = i; break }
  }
  if (end < 0) throw new Error('This Excel file is damaged: it could not be opened.')
  const count = view.getUint16(end + 10, true)
  let at = view.getUint32(end + 16, true)
  const out = new Map<string, Entry>()
  const names = new TextDecoder('utf-8')
  for (let n = 0; n < count; n += 1) {
    if (at + 46 > bytes.length || view.getUint32(at, true) !== ZIP_CENTRAL) {
      throw new Error('This Excel file is damaged: it could not be opened.')
    }
    const method = view.getUint16(at + 10, true)
    const size = view.getUint32(at + 20, true)
    const nameLength = view.getUint16(at + 28, true)
    const extraLength = view.getUint16(at + 30, true)
    const commentLength = view.getUint16(at + 32, true)
    const offset = view.getUint32(at + 42, true)
    const name = names.decode(bytes.subarray(at + 46, at + 46 + nameLength))
    out.set(name.replace(/\\/g, '/').replace(/^\//, ''), { method, size, offset })
    at += 46 + nameLength + extraLength + commentLength
  }
  return out
}

async function inflate(data: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([new Uint8Array(data)]).stream().pipeThrough(new DecompressionStream('deflate-raw'))
  return new Uint8Array(await new Response(stream).arrayBuffer())
}

async function read(bytes: Uint8Array, all: Map<string, Entry>, name: string): Promise<string | null> {
  const entry = all.get(name)
  if (!entry) return null
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (view.getUint32(entry.offset, true) !== ZIP_LOCAL) throw new Error('This Excel file is damaged: it could not be opened.')
  const start = entry.offset + 30 + view.getUint16(entry.offset + 26, true) + view.getUint16(entry.offset + 28, true)
  const data = bytes.subarray(start, start + entry.size)
  let raw: Uint8Array
  if (entry.method === 0) raw = data
  else if (entry.method === 8) raw = await inflate(data)
  else throw new Error('This Excel file is saved in a way that cannot be read. Save it again in Excel and try once more.')
  return new TextDecoder('utf-8').decode(raw)
}

/** XML's own escapes, and the `_x000D_` form Excel uses for control characters. */
function unescapeXml(text: string): string {
  return text
    .replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (_, e: string) => {
      if (e === 'amp') return '&'
      if (e === 'lt') return '<'
      if (e === 'gt') return '>'
      if (e === 'quot') return '"'
      if (e === 'apos') return "'"
      const code = e.startsWith('#x') ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)
      return String.fromCodePoint(code)
    })
    .replace(/_x([0-9A-Fa-f]{4})_/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)))
}

/** The text of a string item: every run's `<t>`, never the phonetic guide (`<rPh>`). */
function itemText(xml: string): string {
  const body = xml.replace(/<rPh\b[\s\S]*?<\/rPh>/g, '')
  let out = ''
  for (const m of body.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>|<t(?:\s[^>]*)?\/>/g)) out += m[1] ?? ''
  return unescapeXml(out)
}

function attribute(tag: string, name: string): string | null {
  const m = new RegExp(`\\s${name}="([^"]*)"`).exec(tag)
  return m ? unescapeXml(m[1]!) : null
}

function columnIndex(ref: string): number {
  let n = 0
  for (const ch of ref) {
    const c = ch.charCodeAt(0)
    if (c < 65 || c > 90) break
    n = n * 26 + (c - 64)
  }
  return n - 1
}

/** Excel's built-in number formats that show a date. */
const DATE_FORMATS = new Set([14, 15, 16, 17, 22, 27, 30, 36, 50, 57])

/** Which cell styles (`s="…"`) show their number as a date. */
function dateStyles(styles: string | null): Set<number> {
  const out = new Set<number>()
  if (!styles) return out
  const custom = new Set<number>()
  for (const m of styles.matchAll(/<numFmt\b[^>]*>/g)) {
    const id = Number(attribute(m[0], 'numFmtId'))
    const code = (attribute(m[0], 'formatCode') ?? '').replace(/"[^"]*"|\[[^\]]*\]|\\./g, '')
    if (/[dy]/i.test(code) && !/^[#0.,%\s]*$/.test(code)) custom.add(id)
  }
  const xfs = /<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/.exec(styles)?.[1] ?? ''
  let index = 0
  for (const m of xfs.matchAll(/<xf\b[^>]*>/g)) {
    const id = Number(attribute(m[0], 'numFmtId') ?? '0')
    if (DATE_FORMATS.has(id) || custom.has(id)) out.add(index)
    index += 1
  }
  return out
}

/** An Excel day number as `YYYY-MM-DD`: day 1 is 1900-01-01, with Excel's 29 Feb 1900. */
function excelDate(serial: number): string {
  const days = Math.floor(serial)
  // A calendar day with no clock and no zone, so read in UTC on purpose.
  const date = new Date(Date.UTC(1899, 11, 30) + days * 86_400_000)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`
}

/** A number as Excel shows it: 15 significant digits, so a saved 12.099999999999999 is 12.1. */
function excelNumber(raw: string): string {
  const n = Number(raw)
  if (!Number.isFinite(n)) return raw
  return String(Number(n.toPrecision(15)))
}

/** Where the workbook's first sheet is, by the workbook's own list. */
function firstSheetPath(workbook: string | null, rels: string | null): string {
  const first = workbook ? /<sheet\b[^>]*>/.exec(workbook)?.[0] : undefined
  const id = first ? (attribute(first, 'r:id') ?? attribute(first, 'id')) : null
  if (id && rels) {
    for (const m of rels.matchAll(/<Relationship\b[^>]*>/g)) {
      if (attribute(m[0], 'Id') !== id) continue
      const target = attribute(m[0], 'Target') ?? ''
      return target.startsWith('/') ? target.slice(1) : `xl/${target}`.replace(/\/\.\//g, '/')
    }
  }
  return 'xl/worksheets/sheet1.xml'
}

/**
 * The first sheet's rows. Cells Excel left out (an empty cell is not written)
 * come back as `''`, so every column stays in its place.
 */
export async function readXlsx(bytes: Uint8Array): Promise<string[][]> {
  if (!isZip(bytes)) throw new Error('This is not an Excel workbook.')
  const all = entries(bytes)
  const workbook = await read(bytes, all, 'xl/workbook.xml')
  if (workbook === null) throw new Error('This file is not an Excel workbook (.xlsx). Save it from Excel as "Excel Workbook" and try again.')
  const rels = await read(bytes, all, 'xl/_rels/workbook.xml.rels')
  const sheet = await read(bytes, all, firstSheetPath(workbook, rels))
  if (sheet === null) throw new Error('This Excel file has no sheet in it.')

  const shared = [...((await read(bytes, all, 'xl/sharedStrings.xml')) ?? '').matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>|<si\s*\/>/g)]
    .map((m) => itemText(m[1] ?? ''))
  const dates = dateStyles(await read(bytes, all, 'xl/styles.xml'))

  const rows: string[][] = []
  const data = /<sheetData\b[^>]*>([\s\S]*?)<\/sheetData>/.exec(sheet)?.[1] ?? ''
  let nextRow = 0
  for (const r of data.matchAll(/<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g)) {
    const number = attribute(r[1]!, 'r')
    const rowAt = number ? Number(number) - 1 : nextRow
    nextRow = rowAt + 1
    const cells: string[] = []
    let nextColumn = 0
    for (const c of (r[2] ?? '').matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const tag = c[1]!
      const body = c[2] ?? ''
      const ref = attribute(tag, 'r')
      const column = ref ? columnIndex(ref) : nextColumn
      nextColumn = column + 1
      const type = attribute(tag, 't') ?? 'n'
      const v = /<v(?:\s[^>]*)?>([\s\S]*?)<\/v>/.exec(body)?.[1]
      let value = ''
      if (type === 's') value = v === undefined ? '' : shared[Number(v)] ?? ''
      else if (type === 'inlineStr') value = itemText(/<is\b[^>]*>([\s\S]*?)<\/is>/.exec(body)?.[1] ?? '')
      else if (type === 'b') value = v === '1' ? 'TRUE' : v === '0' ? 'FALSE' : ''
      else if (type === 'e') value = ''
      else if (v !== undefined && (type === 'str' || type === 'd')) value = unescapeXml(v)
      else if (v !== undefined) {
        const style = Number(attribute(tag, 's') ?? '0')
        value = dates.has(style) && Number.isFinite(Number(v)) ? excelDate(Number(v)) : excelNumber(unescapeXml(v))
      }
      while (cells.length < column) cells.push('')
      cells[column] = value
    }
    while (rows.length < rowAt) rows.push([])
    rows[rowAt] = cells
  }
  return rows
}

/** Rows as CSV text, every field quoted, for the importers that read CSV. */
function asCsv(rows: string[][]): string {
  return rows.map((r) => r.map((cell) => `"${cell.replace(/"/g, '""')}"`).join(',')).join('\r\n')
}

/**
 * A file a person picked to import, as CSV text: an Excel workbook's first
 * sheet, or a CSV in whatever encoding it was saved in.
 *
 * Refuses a CSV that has already lost its letters. Excel's plain "CSV (Comma
 * delimited)" writes `?` for every Tamil letter, and importing that would make
 * items called "????" that someone then has to rename one at a time. Saying so,
 * with what to do instead, is better than a shop full of question marks.
 */
export async function readSpreadsheet(bytes: Uint8Array): Promise<string> {
  if (isZip(bytes)) return asCsv(await readXlsx(bytes))
  const text = decodeSpreadsheet(bytes)
  const line = text.split(/\r\n|\n|\r/).findIndex((l) => /\?\?/.test(l))
  if (line >= 0) {
    throw new Error(
      `Line ${line + 1} of this file has "??" where letters should be. That happens when Excel saves `
      + 'Tamil (or any language other than English) as "CSV (Comma delimited)": it cannot hold those '
      + 'letters and writes "?" instead, so they are gone from the file. Choose the Excel workbook (.xlsx) '
      + 'itself, or in Excel use Save As and pick "CSV UTF-8 (Comma delimited)".',
    )
  }
  return text
}
