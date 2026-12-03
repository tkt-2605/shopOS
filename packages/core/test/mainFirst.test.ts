import { describe, it, expect, afterEach, beforeAll } from 'vitest'
import { useLicenceKeys } from '../src/services/licence.js'
import { canInstall, updateWords, type UpdateStage } from '../src/services/update.js'
import { setAppVersion, appVersionOf, forgetAppVersions, laterRelease } from '../src/services/sync/versionGap.js'
import { TEST_KEYS } from './licenceHelper.js'
import { as, shopOverHttp, catchUp, closeShops, TILL_A, type Shop } from './httpShop.js'

/**
 * The main updates first (`update-rollout.md`, step 10).
 *
 * The main says its release in every `hello`; a counter keeps what it heard
 * and does not install a later release than its main runs -- not without the
 * person saying so, by pressing Install a second time. The main itself, and a
 * counter that has not heard from its main since it started, are not held.
 */

beforeAll(() => { useLicenceKeys(TEST_KEYS) })
afterEach(async () => {
  setAppVersion(null)
  forgetAppVersions()
  await closeShops()
})

const ready = (version: string): UpdateStage => ({
  stage: 'ready', update: { version, notes: '', publishedAt: null },
})

/** Both drawers closed, so the only thing that can hold an install is the main's release. */
async function drawersClosed(s: Shop) {
  for (const t of [s.a, s.b]) await t.db.execute(`UPDATE cash_sessions SET closed_at = ?, docstatus = 1`, [new Date().toISOString()])
}

describe('a counter and its main, on different releases', () => {
  it('hears the main’s release on every round', async () => {
    const s = await shopOverHttp()
    setAppVersion('0.8.5') // the process is both tills; this is what A says when asked
    await catchUp(s)
    expect(appVersionOf(TILL_A)).toBe('0.8.5')
  })

  it('will not install past its main the first time, and will the second', async () => {
    const s = await shopOverHttp()
    setAppVersion('0.8.5')
    await catchUp(s)
    await drawersClosed(s)

    const first = await as(s.b, () => canInstall(s.b.db, ready('0.8.6')))
    expect(first).toEqual({ ok: false, code: 'MAIN_BEHIND', mainVersion: '0.8.5' })
    expect(updateWords(ready('0.8.6'), first.ok ? undefined : first))
      .toBe('Version 0.8.6 is ready, but the main till still runs 0.8.5. Update the main till first, or press Install again to update this one now')

    expect(await as(s.b, () => canInstall(s.b.db, ready('0.8.6'), { mainBehindWaived: true }))).toEqual({ ok: true })
  })

  it('installs the release its main already runs, or an older one', async () => {
    const s = await shopOverHttp()
    setAppVersion('0.8.6')
    await catchUp(s)
    await drawersClosed(s)
    expect(await as(s.b, () => canInstall(s.b.db, ready('0.8.6')))).toEqual({ ok: true })
  })

  it('does not hold the main, or a counter that has not heard from it', async () => {
    const s = await shopOverHttp()
    await drawersClosed(s)
    // Nothing heard: the process never said a version, so A's hello carried none.
    await catchUp(s)
    expect(appVersionOf(TILL_A)).toBeNull()
    expect(await as(s.b, () => canInstall(s.b.db, ready('0.9.0')))).toEqual({ ok: true })
    // And the main is never held by this rule, whatever it has heard.
    expect(await as(s.a, () => canInstall(s.a.db, ready('0.9.0')))).toEqual({ ok: true })
  })
})

describe('which release is later', () => {
  it('compares by number, not by letters', () => {
    expect(laterRelease('0.10.0', '0.9.9')).toBe(true)
    expect(laterRelease('0.8.6', '0.8.6')).toBe(false)
    expect(laterRelease('v1.0.0', '0.99.99')).toBe(true)
    expect(laterRelease('0.8.5', '0.8.6')).toBe(false)
  })
})
