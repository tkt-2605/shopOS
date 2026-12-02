import { describe, it, expect } from 'vitest'
import { fromEnvironment } from '../src/config.js'

/**
 * The portal read from an env file with lines left empty.
 *
 * `deploy/portal/portal.env.example` is copied and filled in by hand, and Docker
 * passes every unfilled `NAME=` as an empty string. Each of those must mean
 * "not set": an empty licence key used to stop the portal starting, and an
 * empty admin token reported issuing as enabled with no token able to match.
 */
const blankFile = {
  SHOPOS_PORTAL_DB: ':memory:',
  SHOPOS_LICENCE_KEY: '',
  SHOPOS_LICENCE_KID: '',
  SHOPOS_ADMIN_TOKEN: '   ',
  SHOPOS_VENDOR_PHONES: '',
  SHOPOS_OTP_CHANNELS: '',
  SHOPOS_DIGEST_TOKEN: '',
  SHOPOS_DIGEST_CHAT: '',
  SHOPOS_PORTAL_FILES: '',
}

describe('a portal started from a half-filled env file', () => {
  it('starts, with every blank line read as not set', async () => {
    const portal = await fromEnvironment(blankFile)
    try {
      expect(portal.signingKey).toBeNull()
      expect(portal.adminToken).toBeNull()
      expect(portal.kid).toBe('shopos-dev')
      expect(portal.channel.name).toBe('console')
      expect(portal.vendors?.size ?? 0).toBe(0)
      expect(portal.digestBot).toBeNull()
      expect(portal.filesDir).toBe('portal-files')
    } finally {
      await portal.close()
    }
  })

  it('still takes a value that is filled in', async () => {
    const portal = await fromEnvironment({ ...blankFile, SHOPOS_ADMIN_TOKEN: 'a-long-secret', SHOPOS_LICENCE_KID: 'shopos-2026' })
    try {
      expect(portal.adminToken).toBe('a-long-secret')
      expect(portal.kid).toBe('shopos-2026')
    } finally {
      await portal.close()
    }
  })
})
