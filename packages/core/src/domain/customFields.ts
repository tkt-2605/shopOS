/**
 * Fields of the shop's own (091): what they may be on, what they may hold, and
 * whether a value fits. Pure.
 *
 * The lists are here rather than in a CHECK, so a new kind of record or value
 * is a release of code, never a change tills cannot sync across.
 */

export const FIELD_ENTITIES = ['products', 'customers', 'suppliers', 'bills'] as const
export type FieldEntity = (typeof FIELD_ENTITIES)[number]

export const FIELD_KINDS = ['text', 'number', 'date', 'yes_no', 'choice'] as const
export type FieldKind = (typeof FIELD_KINDS)[number]

export interface FieldDef {
  id: string
  entity: FieldEntity
  name: string
  kind: FieldKind
  /** For a choice, the choices; empty otherwise. */
  choices: string[]
}

export type FieldValue = string | number | boolean
/** What the `extra` column holds: values by field id. */
export type Extra = Record<string, FieldValue>

export const isFieldEntity = (v: string): v is FieldEntity => (FIELD_ENTITIES as readonly string[]).includes(v)
export const isFieldKind = (v: string): v is FieldKind => (FIELD_KINDS as readonly string[]).includes(v)

/** Whether `value` fits the field; text is at most 200 characters, a date is YYYY-MM-DD. */
export function fits(def: FieldDef, value: FieldValue): boolean {
  switch (def.kind) {
    case 'text': return typeof value === 'string' && value.length <= 200
    case 'number': return typeof value === 'number' && Number.isFinite(value)
    case 'date': return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value))
    case 'yes_no': return typeof value === 'boolean'
    case 'choice': return typeof value === 'string' && def.choices.includes(value)
  }
}

/**
 * The `extra` to store from values typed: each kept only if its field is one
 * of `defs` and the value fits, empty text dropped. Fields not in `defs` that
 * `before` already held are kept, so a field switched off or added on a newer
 * till is not wiped by an edit here.
 */
export function mergeExtra(defs: readonly FieldDef[], before: Extra, values: Readonly<Record<string, FieldValue | null>>):
  { extra: Extra; refused: string[] } {
  const byId = new Map(defs.map((d) => [d.id, d]))
  const extra: Extra = { ...before }
  const refused: string[] = []
  for (const [id, value] of Object.entries(values)) {
    const def = byId.get(id)
    if (!def) { refused.push(id); continue }
    if (value === null || value === '') { delete extra[id]; continue }
    if (!fits(def, value)) { refused.push(id); continue }
    extra[id] = typeof value === 'string' ? value.trim() : value
  }
  return { extra, refused }
}

/** The column's text read back; anything that is not an object of values reads as none. */
export function readExtra(text: string | null): Extra {
  if (!text) return {}
  try {
    const parsed: unknown = JSON.parse(text)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Extra : {}
  } catch {
    return {}
  }
}
