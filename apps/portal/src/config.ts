import { openDatabase } from '@shopos/core/node'
import type { PortalDeps } from './http.js'
import { migratePortal } from './store.js'
import { AddressThrottle } from './auth/throttle.js'
import { loadSigningKey } from './keys.js'
import { firstThatWorks, type OtpChannel } from './otp/channel.js'
import { telegramGateway } from './otp/telegram.js'
import { consoleChannel, smsChannel, whatsappChannel } from './otp/channels.js'
import { parseVendors } from './console/vendor.js'
import type { DigestBot } from './health/digest.js'

/**
 * Everything the portal reads from its environment, in one place.
 *
 * | Variable | Default | What it is |
 * |---|---|---|
 * | `SHOPOS_PORTAL_DB` | `portal.db` | the portal's SQLite file |
 * | `SHOPOS_LICENCE_KEY` | unset | the Ed25519 private key, base64url PKCS#8 |
 * | `SHOPOS_LICENCE_KID` | `shopos-dev` | which key that is |
 * | `SHOPOS_ADMIN_TOKEN` | unset | the shared secret for `POST /v1/licences` |
 * | `SHOPOS_TELEGRAM_TOKEN` | unset | Telegram Gateway access token |
 * | `SHOPOS_OTP_CHANNELS` | `console` | comma-separated, tried in order |
 * | `SHOPOS_EXPOSE_CODES` | unset | `1` returns OTP codes in the response |
 * | `SHOPOS_VENDOR_PHONES` | unset | who may use `/console`: `+91...:admin,+91...:view` |
 * | `SHOPOS_DIGEST_TOKEN` | unset | the bot that sends the morning digest |
 * | `SHOPOS_DIGEST_CHAT` | unset | the chat it goes to |
 * | `SHOPOS_PORTAL_FILES` | `portal-files` | where data sent to support is kept, encrypted |
 *
 * **Every secret is unset by default and every unset secret disables its
 * feature rather than weakening it.** No signing key means the issuing route
 * answers 503; no admin token means the route is not there at all; no
 * Telegram token means that channel reports itself unavailable and the chain
 * moves on. A portal started with nothing configured is a portal that can do
 * nothing, which is the only safe thing for it to be.
 *
 * `SHOPOS_EXPOSE_CODES` is the one that can hurt: it puts the OTP in the HTTP
 * response so a developer with no SMS provider can sign in. `fromEnvironment`
 * refuses to honour it when a real channel is configured, so it cannot be
 * left on by accident in something that is actually delivering codes.
 */

export interface PortalConfig extends PortalDeps {
  /** Null when no bot is set: the digest is then not sent, and `/console` still shows everything. */
  digestBot: DigestBot | null
  /** Closed on shutdown. */
  close: () => Promise<void>
}

/**
 * A setting, or null when it is missing or blank.
 *
 * An env file passes `SHOPOS_LICENCE_KEY=` as an empty string, not as unset,
 * and every template line left unfilled is one of those. Read as given, an
 * empty key stopped the portal starting and an empty admin token said issuing
 * was enabled when no token could ever match it.
 */
function setting(env: NodeJS.ProcessEnv, name: string): string | null {
  const value = env[name]?.trim()
  return value ? value : null
}

export async function fromEnvironment(
  env: NodeJS.ProcessEnv = process.env,
): Promise<PortalConfig> {
  const db = openDatabase(setting(env, 'SHOPOS_PORTAL_DB') ?? 'portal.db')
  await migratePortal(db)

  const privateKey = setting(env, 'SHOPOS_LICENCE_KEY')
  const signingKey = privateKey === null ? null : await loadSigningKey(privateKey)

  const names = (setting(env, 'SHOPOS_OTP_CHANNELS') ?? 'console').split(',').map((n) => n.trim())
  const channels = names.map((name) => channelNamed(name, env))
  const channel = firstThatWorks(channels)

  const onlyDevChannels = names.every((name) => name === 'console')
  const exposeCodes = env['SHOPOS_EXPOSE_CODES'] === '1' && onlyDevChannels

  if (env['SHOPOS_EXPOSE_CODES'] === '1' && !onlyDevChannels) {
    process.stderr.write(
      '[portal] SHOPOS_EXPOSE_CODES ignored: a real OTP channel is configured\n',
    )
  }

  return {
    db,
    channel,
    signingKey,
    kid: setting(env, 'SHOPOS_LICENCE_KID') ?? 'shopos-dev',
    adminToken: setting(env, 'SHOPOS_ADMIN_TOKEN'),
    ...(exposeCodes ? { exposeCodes: true } : {}),
    throttle: new AddressThrottle(),
    vendors: parseVendors(setting(env, 'SHOPOS_VENDOR_PHONES') ?? undefined),
    filesDir: setting(env, 'SHOPOS_PORTAL_FILES') ?? 'portal-files',
    digestBot: setting(env, 'SHOPOS_DIGEST_TOKEN') && setting(env, 'SHOPOS_DIGEST_CHAT')
      ? { token: setting(env, 'SHOPOS_DIGEST_TOKEN')!, chat: setting(env, 'SHOPOS_DIGEST_CHAT')! }
      : null,
    close: () => db.close(),
  }
}

function channelNamed(name: string, env: NodeJS.ProcessEnv): OtpChannel {
  switch (name) {
    case 'console': return consoleChannel()
    case 'telegram': return telegramGateway({ token: setting(env, 'SHOPOS_TELEGRAM_TOKEN') })
    case 'sms': return smsChannel()
    case 'whatsapp': return whatsappChannel()
    default:
      throw new Error(
        `unknown OTP channel "${name}" — one of console, telegram, sms, whatsapp`,
      )
  }
}
