import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { listCustomFields, addCustomField, setCustomFieldOn } from '../src/services/customFields.js'
import { fits, mergeExtra, readExtra, type FieldDef } from '../src/domain/customFields.js'
import { freshDb, type Fixture } from './helpers.js'

/** Fields of the shop's own (091): defined once, values kept on the record. */

let fx: Fixture
beforeEach(async () => { fx = await freshDb() })
afterEach(async () => { await fx.db.close() })
const admin = () => ({ actorId: fx.adminId })

const size: FieldDef = { id: 'f1', entity: 'products', name: 'Size', kind: 'choice', choices: ['S', 'M', 'L'] }
const due: FieldDef = { id: 'f2', entity: 'bills', name: 'Vehicle', kind: 'text', choices: [] }

describe('defining a field', () => {
  it('on items, customers, suppliers and bills, of the five kinds', async () => {
    const made = await addCustomField(fx.db, admin(), { entity: 'customers', name: ' Chest ', kind: 'number' })
    expect(made.ok).toBe(true)
    expect((await listCustomFields(fx.db, 'customers')).map((f) => [f.name, f.kind])).toEqual([['Chest', 'number']])
    expect(await addCustomField(fx.db, admin(), { entity: 'staff', name: 'X', kind: 'text' })).toEqual({ ok: false, code: 'BAD_ENTITY' })
    expect(await addCustomField(fx.db, admin(), { entity: 'bills', name: 'X', kind: 'colour' })).toEqual({ ok: false, code: 'BAD_KIND' })
    expect(await addCustomField(fx.db, admin(), { entity: 'bills', name: 'X', kind: 'choice', choices: [' '] })).toEqual({ ok: false, code: 'NO_CHOICES' })
  })

  it('switched off leaves the list, and comes back when switched on', async () => {
    const made = await addCustomField(fx.db, admin(), { entity: 'products', name: 'Size', kind: 'choice', choices: ['S', 'M', 'S'] })
    if (!made.ok) throw new Error('not made')
    expect((await listCustomFields(fx.db, 'products'))[0]!.choices).toEqual(['S', 'M'])
    await setCustomFieldOn(fx.db, admin(), made.fieldId, false)
    expect(await listCustomFields(fx.db, 'products')).toEqual([])
    expect(await listCustomFields(fx.db, 'products', { includeOff: true })).toHaveLength(1)
  })
})

describe('a value', () => {
  it('fits its field’s kind', () => {
    expect(fits(size, 'M')).toBe(true)
    expect(fits(size, 'XL')).toBe(false)
    expect(fits({ ...due, kind: 'number' }, 12.5)).toBe(true)
    expect(fits({ ...due, kind: 'number' }, '12')).toBe(false)
    expect(fits({ ...due, kind: 'date' }, '2026-12-31')).toBe(true)
    expect(fits({ ...due, kind: 'date' }, '31/12/2026')).toBe(false)
    expect(fits({ ...due, kind: 'yes_no' }, true)).toBe(true)
    expect(fits(due, 'x'.repeat(201))).toBe(false)
  })

  it('is merged into what the record held, keeping fields this till does not know', () => {
    const { extra, refused } = mergeExtra([size], { f9: 'from a newer till', f1: 'S' }, { f1: 'L', f2: 'TN 45' })
    expect(extra).toEqual({ f9: 'from a newer till', f1: 'L' })
    expect(refused).toEqual(['f2'])
    expect(mergeExtra([size], { f1: 'S' }, { f1: null }).extra).toEqual({})
  })

  it('reads back as none from anything that is not an object', () => {
    expect(readExtra(null)).toEqual({})
    expect(readExtra('[1]')).toEqual({})
    expect(readExtra('not json')).toEqual({})
    expect(readExtra('{"f1":"M"}')).toEqual({ f1: 'M' })
  })
})
