import { describe, expect, it } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * The library knows databases, devices, time and change -- never a shop.
 * The day it imports ShopOS's core it can no longer be lifted into another
 * project, and nothing else would notice: core re-exports it, so every test
 * still passes. This one does not.
 */
const SRC = join(dirname(fileURLToPath(import.meta.url)), '..', 'src')

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? files(join(dir, e.name)) : e.name.endsWith('.ts') ? [join(dir, e.name)] : [])
}

function specifiers(source: string): string[] {
  return [...source.matchAll(/(?:from|import)\s*\(?\s*['"]([^'"]+)['"]/g)].map((m) => m[1]!)
}

describe('the sync library stands alone', () => {
  it('imports only itself, node and its own packages, never ShopOS', () => {
    const found: string[] = []
    for (const file of files(SRC)) {
      for (const spec of specifiers(readFileSync(file, 'utf8'))) {
        const ok = spec.startsWith('./') || spec.startsWith('node:') || spec === 'drizzle-orm' || spec.startsWith('drizzle-orm/')
        if (!ok) found.push(`${file.slice(SRC.length + 1)}: ${spec}`)
      }
    }
    expect(found).toEqual([])
  })

  it('catches a reach into core', () => {
    expect(specifiers("import { schema } from '../../core/src/db/q.js'")).toEqual(['../../core/src/db/q.js'])
    expect(specifiers("import { x } from '@shopos/core'")).toEqual(['@shopos/core'])
  })
})
