import { describe, it, expect } from 'vitest'
import { plainText, decodeSpreadsheet } from '../src/domain/plainText.js'
import { parseCsv } from '../src/domain/csv.js'

describe('plain text for names', () => {
  it('writes out the fractions Excel makes of 1/2', () => {
    expect(plainText('Pipe ½ inch')).toBe('Pipe 1/2 inch')
    expect(plainText('Rope 2½ m')).toBe('Rope 2 1/2 m')
    expect(plainText('Bolt ¾"')).toBe('Bolt 3/4"')
    expect(plainText('Tap 1⁄2')).toBe('Tap 1/2')
  })

  it('makes curly quotes, dashes and odd spaces plain', () => {
    expect(plainText('Children’s “Gold” pen – blue')).toBe('Children\'s "Gold" pen - blue')
    expect(plainText('Rice  5 kg​ ')).toBe('Rice 5 kg')
    expect(plainText('Tile 2×2')).toBe('Tile 2x2')
  })

  it('repairs a UTF-8 file that was read as the Windows code page', () => {
    expect(plainText('Pipe Â½ inch')).toBe('Pipe 1/2 inch')
    expect(plainText('Childrenâ€™s pen')).toBe("Children's pen")
  })

  it('leaves letters of any script alone', () => {
    expect(plainText('அரிசி 5 kg')).toBe('அரிசி 5 kg')
    expect(plainText('Café crème')).toBe('Café crème')
  })
})

describe('reading a spreadsheet file', () => {
  it('reads Excel’s plain CSV, saved in the Windows code page, without turning ½ into �', () => {
    const bytes = new Uint8Array([...new TextEncoder().encode('name\nPipe '), 0xBD, ...new TextEncoder().encode(' inch\n')])
    const text = decodeSpreadsheet(bytes)
    expect(text).toBe('name\nPipe ½ inch\n')
    expect(parseCsv(text)[1]).toEqual(['Pipe 1/2 inch'])
  })

  it('reads UTF-8 with and without its mark, and UTF-16 as Excel’s Unicode text saves it', () => {
    const utf8 = new TextEncoder().encode('Pipe ½')
    expect(decodeSpreadsheet(utf8)).toBe('Pipe ½')
    expect(decodeSpreadsheet(new Uint8Array([0xEF, 0xBB, 0xBF, ...utf8]))).toBe('Pipe ½')
    const utf16 = new Uint8Array([0xFF, 0xFE, ...[...'Pipe ½'].flatMap((c) => [c.charCodeAt(0) & 0xFF, c.charCodeAt(0) >> 8])])
    expect(decodeSpreadsheet(utf16)).toBe('Pipe ½')
  })
})
