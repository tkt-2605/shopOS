import { describe, it, expect } from 'vitest'
import { deflateRawSync } from 'node:zlib'
import { readXlsx, readSpreadsheet } from '../src/domain/xlsx.js'
import { parseCsvRecords } from '../src/domain/csv.js'

/** A zip of these files, deflated as Excel writes them. Just enough of the format to be honest. */
function zip(files: Record<string, string>): Uint8Array {
  const local: Buffer[] = []
  const central: Buffer[] = []
  let offset = 0
  for (const [name, text] of Object.entries(files)) {
    const raw = Buffer.from(text, 'utf8')
    const data = deflateRawSync(raw)
    const nameBytes = Buffer.from(name, 'utf8')
    const head = Buffer.alloc(30)
    head.writeUInt32LE(0x04034b50, 0); head.writeUInt16LE(20, 4); head.writeUInt16LE(8, 8)
    head.writeUInt32LE(data.length, 18); head.writeUInt32LE(raw.length, 22); head.writeUInt16LE(nameBytes.length, 26)
    local.push(head, nameBytes, data)
    const entry = Buffer.alloc(46)
    entry.writeUInt32LE(0x02014b50, 0); entry.writeUInt16LE(20, 6); entry.writeUInt16LE(8, 10)
    entry.writeUInt32LE(data.length, 20); entry.writeUInt32LE(raw.length, 24); entry.writeUInt16LE(nameBytes.length, 28)
    entry.writeUInt32LE(offset, 42)
    central.push(entry, nameBytes)
    offset += head.length + nameBytes.length + data.length
  }
  const dir = Buffer.concat(central)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(central.length / 2, 8); end.writeUInt16LE(central.length / 2, 10)
  end.writeUInt32LE(dir.length, 12); end.writeUInt32LE(offset, 16)
  return new Uint8Array(Buffer.concat([...local, dir, end]))
}

const NS = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"'

function workbook(sheet: string, shared: string[], styles = ''): Uint8Array {
  return zip({
    'xl/workbook.xml': `<workbook ${NS} xmlns:r="r"><sheets><sheet name="Items" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="rId1" Type="worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
    'xl/worksheets/sheet1.xml': `<worksheet ${NS}><sheetData>${sheet}</sheetData></worksheet>`,
    'xl/sharedStrings.xml': `<sst ${NS}>${shared.map((s) => `<si><t xml:space="preserve">${s}</t></si>`).join('')}</sst>`,
    ...(styles ? { 'xl/styles.xml': styles } : {}),
  })
}

describe('an Excel workbook picked to import', () => {
  it('keeps Tamil names as Tamil, which a plain CSV from Excel cannot', async () => {
    const book = workbook(
      '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>'
      + '<row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2"><v>45</v></c></row>'
      + '<row r="3"><c r="A3" t="s"><v>3</v></c><c r="B3"><v>120</v></c></row>',
      ['name', 'rate', 'புளி ', 'துவரம்பருப்பு'],
    )
    expect(await readXlsx(book)).toEqual([['name', 'rate'], ['புளி ', '45'], ['துவரம்பருப்பு', '120']])
    const { rows } = parseCsvRecords(await readSpreadsheet(book))
    expect(rows.map((r) => r.values.name)).toEqual(['புளி', 'துவரம்பருப்பு'])
  })

  it('keeps every column in its place when Excel left empty cells out', async () => {
    const book = workbook(
      '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" t="s"><v>1</v></c></row>'
      + '<row r="3"><c r="C3"><v>7</v></c></row>',
      ['name', 'brand'],
    )
    expect(await readXlsx(book)).toEqual([['name', '', 'brand'], [], ['', '', '7']])
  })

  it('reads a number as Excel shows it, and a barcode whole', async () => {
    const book = workbook(
      '<row r="1"><c r="A1"><v>12.099999999999999</v></c><c r="B1"><v>8901030865278</v></c>'
      + '<c r="C1" t="inlineStr"><is><t>a &amp; b</t></is></c><c r="D1" t="str"><v>made by a formula</v></c></row>',
      [],
    )
    expect(await readXlsx(book)).toEqual([['12.1', '8901030865278', 'a & b', 'made by a formula']])
  })

  it('reads a date-formatted cell as the day it shows', async () => {
    const styles = `<styleSheet ${NS}><numFmts><numFmt numFmtId="164" formatCode="dd/mm/yyyy"/></numFmts>`
      + '<cellXfs><xf numFmtId="0"/><xf numFmtId="164"/><xf numFmtId="14"/></cellXfs></styleSheet>'
    const book = workbook('<row r="1"><c r="A1" s="1"><v>46379</v></c><c r="B1" s="2"><v>46022</v></c><c r="C1"><v>46377</v></c></row>', [], styles)
    expect(await readXlsx(book)).toEqual([['2026-12-23', '2025-12-31', '46377']])
  })

  it('reads rich text whole, and leaves out the phonetic guide', async () => {
    const book = zip({
      'xl/workbook.xml': `<workbook ${NS}><sheets><sheet name="S" sheetId="1"/></sheets></workbook>`,
      'xl/worksheets/sheet1.xml': `<worksheet ${NS}><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c></row></sheetData></worksheet>`,
      'xl/sharedStrings.xml': `<sst ${NS}><si><r><t>கடு</t></r><r><rPr><b/></rPr><t>கு</t></r><rPh><t>x</t></rPh></si></sst>`,
    })
    expect(await readXlsx(book)).toEqual([['கடுகு']])
  })
})

describe('a CSV picked to import', () => {
  it('is read as before when it is whole', async () => {
    const bytes = new TextEncoder().encode('﻿name,rate\r\nகடுகு,30\r\n')
    expect(parseCsvRecords(await readSpreadsheet(bytes)).rows[0]!.values.name).toBe('கடுகு')
  })

  it('is refused, saying what to do, when Excel has already written "?" for its letters', async () => {
    const bytes = new TextEncoder().encode('name,rate\r\nRice,50\r\n???? ,45\r\n')
    await expect(readSpreadsheet(bytes)).rejects.toThrow(/Line 3 .*CSV UTF-8/)
  })
})
