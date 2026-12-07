import type { SqlDriver } from '../../db/driver.js'
import type { ChangeBatch, ChangeRecord } from '../../domain/replicaShape.js'

/**
 * What runs after a merge, without sync knowing what any of it is.
 *
 * Several figures are caches of rows that travel separately -- the stock on
 * hand of its movements, a loyalty entry's spent points of the redemptions, a
 * bill line's returned quantity of the returns -- and a merge that brings in
 * one half leaves the cache wrong until something works it out again. That
 * used to be `sync/apply.ts` importing each feature's repair by name, which
 * tied sync to every feature with a cache and was most of the nine-service
 * tangle the modularity review found (roadmap Phase 2).
 *
 * Now each feature registers its own step, in its own file, and sync runs
 * whatever is registered, in `order`. A new feature with a cache adds a step
 * beside its own code and sync does not change. `afterMergeGuard.test.ts`
 * holds that loading the core registers every step, and that this folder
 * imports none of the features.
 */
export interface AfterMergeStep<Ctx = unknown> {
  /** Unique; registering the same name again replaces it. */
  name: string
  /** Lower runs first. A step that must see another's result goes after it. */
  order: number
  /**
   * Read before the merge, for what is indistinguishable after it -- whether a
   * return was already cancelled here, say. Optional.
   */
  prepare?: (db: SqlDriver, batch: ChangeBatch) => Promise<Ctx>
  /** The ids this step should look at, from what arrived; null for "cannot tell, look at everything". */
  scope: (arrived: readonly ChangeRecord[]) => string[] | null
  /** Puts the cache right. Answers how many it found and could not repair on its own. */
  repair: (db: SqlDriver, ids: string[] | null, ctx: Ctx) => Promise<number>
}

const steps = new Map<string, AfterMergeStep>()

export function afterMerge<Ctx>(step: AfterMergeStep<Ctx>): void {
  steps.set(step.name, step as AfterMergeStep)
}

/** The steps registered, in the order they run. For the guard test and a support screen. */
export function afterMergeSteps(): readonly AfterMergeStep[] {
  return [...steps.values()].sort((a, b) => a.order - b.order)
}

/** Each step's `prepare`, before the merge. */
export async function prepareAfterMerge(db: SqlDriver, batch: ChangeBatch): Promise<Map<string, unknown>> {
  const ctx = new Map<string, unknown>()
  for (const step of afterMergeSteps()) if (step.prepare) ctx.set(step.name, await step.prepare(db, batch))
  return ctx
}

/** Every step whose scope is not empty. Answers how many caches were held for a person. */
export async function runAfterMerge(
  db: SqlDriver, arrived: readonly ChangeRecord[], ctx: ReadonlyMap<string, unknown>,
): Promise<number> {
  let held = 0
  for (const step of afterMergeSteps()) {
    const ids = step.scope(arrived)
    if (ids !== null && ids.length === 0) continue
    held += await step.repair(db, ids, ctx.get(step.name))
  }
  return held
}

/**
 * The ids a batch names for one purpose, or null for "cannot tell" -- a
 * deletion in one of the tables carries no row to read them from, and the step
 * then looks at everything, which is slow and correct.
 */
export function idsIn(
  records: readonly ChangeRecord[],
  tables: ReadonlySet<string>,
  pick: (record: ChangeRecord) => unknown,
): string[] | null {
  const ids = new Set<string>()
  for (const record of records) {
    if (!tables.has(record.table)) continue
    const id = pick(record)
    if (typeof id !== 'string') {
      if (record.row === null) return null
      continue
    }
    ids.add(id)
  }
  return [...ids]
}
