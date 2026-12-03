import { readFileSync } from 'node:fs'

/**
 * Which shops are frozen on the release they have, as `release-holds.json` at
 * the root of the repository says (`tools/release.ts freeze`). The release tool
 * holds them from every release; the console only shows it, beside each shop.
 *
 * The file reaches the portal however it is deployed: `deploy/portal/compose.yml`
 * mounts it read-only and names it in `SHOPOS_HOLDS_FILE`. Read on each request,
 * so a freeze committed and pulled shows without a restart. A portal with no
 * file shows nothing frozen, which is the truth as far as it can see.
 */
export interface FrozenShop { since: string; why: string }

/** The eight characters a shop is known by on its reports. */
export const shortId = (id: string): string => id.replace(/[^0-9a-zA-Z]/g, '').slice(0, 8).toLowerCase()

export function frozenShops(path: string | undefined = process.env['SHOPOS_HOLDS_FILE']): Map<string, FrozenShop> {
  const out = new Map<string, FrozenShop>()
  if (!path) return out
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as { frozen?: { shop?: unknown; since?: unknown; why?: unknown }[] }
    for (const f of parsed.frozen ?? []) {
      if (typeof f.shop === 'string') out.set(shortId(f.shop), { since: String(f.since ?? ''), why: String(f.why ?? '') })
    }
  } catch {
    /* Missing or unreadable: nothing shown as frozen. The release tool, which
       is what actually holds a shop, reads the file itself and fails loudly. */
  }
  return out
}
