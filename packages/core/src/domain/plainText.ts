/**
 * Shop text as plain characters, and spreadsheet files read in the encoding
 * they were saved in.
 *
 * Names arrived wrong two ways. Excel corrects "1/2" typed in a cell to the
 * single character "½" (and quotes to curly ones), which a receipt printer's
 * character set often does not have, so the roll printed a stray symbol. And
 * Excel's ordinary "CSV (Comma delimited)" is saved in the Windows code page,
 * not UTF-8: read as UTF-8, every "½", "°" or "’" in it became "�".
 */

const FRACTIONS: Record<string, string> = {
  '¼': '1/4', '½': '1/2', '¾': '3/4', '⅐': '1/7', '⅑': '1/9', '⅒': '1/10', '⅓': '1/3', '⅔': '2/3',
  '⅕': '1/5', '⅖': '2/5', '⅗': '3/5', '⅘': '4/5', '⅙': '1/6', '⅚': '5/6', '⅛': '1/8', '⅜': '3/8',
  '⅝': '5/8', '⅞': '7/8',
}

const LOOKALIKES: Record<string, string> = {
  '‘': "'", '’': "'", '‚': "'", '′': "'", '´': "'",
  '“': '"', '”': '"', '„': '"', '″': '"',
  '‐': '-', '‑': '-', '‒': '-', '–': '-', '—': '-', '−': '-',
  '⁄': '/', '∕': '/',
  '…': '...',
  '×': 'x',
}

const SPACES = /[  -   　\t]/g
const INVISIBLE = /[​-‍⁠﻿]/g

/** A UTF-8 file read as the Windows code page: "Â½" for "½", "â€™" for "’". */
const MOJIBAKE = /[ÂÃâ][\u0080-¿ŒœŠšŸŽžƒˆ˜–—‘-„†-•…‰‹›€™]/

/**
 * The text as plain characters: fractions written out ("½" is "1/2", and a
 * number before it gets a space: "2½" is "2 1/2"), curly quotes, dashes and
 * odd spaces as their plain forms, and invisible characters dropped. Letters
 * of any script are left as they are -- Tamil stays Tamil.
 */
export function plainText(text: string): string {
  let s = MOJIBAKE.test(text) ? repairMojibake(text) : text
  s = s.replace(INVISIBLE, '').replace(SPACES, ' ')
  s = s.replace(/(\d)?([¼½¾⅐-⅞])/g, (_, digit: string | undefined, f: string) =>
    `${digit ? `${digit} ` : ''}${FRACTIONS[f] ?? f}`)
  s = s.replace(/[‘’‚′´“”„″‐-—−⁄∕…×]/g,
    (c) => LOOKALIKES[c] ?? c)
  return s.replace(/ {2,}/g, ' ').trim()
}

/** Undoes UTF-8 bytes read one by one as the Windows code page, where it can. */
function repairMojibake(text: string): string {
  const bytes: number[] = []
  for (const ch of text) {
    const b = CP1252_BYTE.get(ch) ?? ch.codePointAt(0)!
    if (b > 0xFF) return text
    bytes.push(b)
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(new Uint8Array(bytes))
  } catch {
    return text
  }
}

/** The characters the Windows code page puts at 0x80-0x9F, back to their bytes. */
const CP1252_BYTE = new Map<string, number>([
  ['€', 0x80], ['‚', 0x82], ['ƒ', 0x83], ['„', 0x84], ['…', 0x85], ['†', 0x86], ['‡', 0x87], ['ˆ', 0x88],
  ['‰', 0x89], ['Š', 0x8A], ['‹', 0x8B], ['Œ', 0x8C], ['Ž', 0x8E], ['‘', 0x91], ['’', 0x92], ['“', 0x93],
  ['”', 0x94], ['•', 0x95], ['–', 0x96], ['—', 0x97], ['˜', 0x98], ['™', 0x99], ['š', 0x9A], ['›', 0x9B],
  ['œ', 0x9C], ['ž', 0x9E], ['Ÿ', 0x9F],
])

/**
 * A spreadsheet or CSV file's text, in the encoding it was saved in: UTF-8
 * (with or without its mark), UTF-16 as Excel's "Unicode text" saves it, or
 * else the Windows code page Excel's plain CSV uses.
 */
export function decodeSpreadsheet(bytes: Uint8Array): string {
  if (bytes[0] === 0xFF && bytes[1] === 0xFE) return new TextDecoder('utf-16le').decode(bytes.subarray(2))
  if (bytes[0] === 0xFE && bytes[1] === 0xFF) return new TextDecoder('utf-16be').decode(bytes.subarray(2))
  const body = bytes[0] === 0xEF && bytes[1] === 0xBB && bytes[2] === 0xBF ? bytes.subarray(3) : bytes
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(body)
  } catch {
    return new TextDecoder('windows-1252').decode(body)
  }
}
