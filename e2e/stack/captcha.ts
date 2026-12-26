/**
 * A stack's CAPTCHA modes: what `POST /login/captcha` writes into the login
 * server's `settings` document for each. The runner loads this file too
 * (`e2e/runner/stacks/captcha.ts`).
 */
export const CAPTCHA_MODES = [
  'off',
  'altcha',
  'hcaptcha',
  'recaptcha',
  'procaptcha-pass',
  'procaptcha-fail'
] as const

export type CaptchaMode = (typeof CAPTCHA_MODES)[number]

/**
 * One mode, under the `settings` document's own field names. A rate map
 * names a challenge type and the requests per second it starts at: every
 * request meets 0, and none meets a rate no stack reaches. The login
 * server's exemptions and per-IP rules still apply to a password login.
 */
export interface CaptchaSettings {
  /** Sign-ups. */
  challengeCreationsPerSecond: Record<string, number>
  /** Password logins. */
  challengePasswordsPerSecond: Record<string, number>
  captchaSiteKeys: Record<string, string>
  captchaSecrets: Record<string, string>
}

export type CaptchaModes = Record<CaptchaMode, CaptchaSettings>

// What the login server reads, copied by hand from edge-login-server: the
// challenge types are its `asChallengeType` (src/types/login-cleaners.ts),
// the fields its `asServerSettings` (src/db/couch-settings.ts). It ignores a
// field it does not know, so compare them when its pin moves.

/** The challenge types with a provider, and so a site key. */
const PROVIDERS = ['hcaptcha', 'procaptcha', 'recaptcha']
/** Altcha is the login server's own, and needs no key. */
const CHALLENGE_TYPES = ['altcha', ...PROVIDERS]
const FIELDS = [
  'challengeCreationsPerSecond',
  'challengePasswordsPerSecond',
  'captchaSiteKeys',
  'captchaSecrets'
]

export function isCaptchaMode(raw: unknown): raw is CaptchaMode {
  return (CAPTCHA_MODES as readonly unknown[]).includes(raw)
}

function asRecord(raw: unknown, at: string): Record<string, unknown> {
  if (raw == null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new TypeError(`${at} must be an object`)
  }
  return raw as Record<string, unknown>
}

/** Checks that an object holds each of these keys, and no other. */
function asExactly(
  raw: unknown,
  keys: readonly string[],
  at: string
): Record<string, unknown> {
  const obj = asRecord(raw, at)
  for (const key of keys) {
    if (!(key in obj)) throw new TypeError(`${at}.${key} is missing`)
  }
  for (const key of Object.keys(obj)) {
    if (!keys.includes(key)) {
      throw new TypeError(`${at}.${key} is not one of ${keys.join(', ')}`)
    }
  }
  return obj
}

function asRates(raw: unknown, at: string): Record<string, number> {
  const rates = Object.entries(asRecord(raw, at))
  if (rates.length === 0) {
    throw new TypeError(`${at} must name a challenge type`)
  }
  return Object.fromEntries(
    rates.map(([type, rate]): [string, number] => {
      if (!CHALLENGE_TYPES.includes(type)) {
        throw new TypeError(
          `${at}.${type} is not one of ${CHALLENGE_TYPES.join(', ')}`
        )
      }
      if (typeof rate !== 'number' || !Number.isFinite(rate) || rate < 0) {
        throw new TypeError(`${at}.${type} must be a finite number, 0 or more`)
      }
      return [type, rate]
    })
  )
}

function asKeys(raw: unknown, at: string): Record<string, string> {
  return Object.fromEntries(
    Object.entries(asRecord(raw, at)).map(([type, key]): [string, string] => {
      if (!PROVIDERS.includes(type)) {
        throw new TypeError(
          `${at}.${type} is not one of ${PROVIDERS.join(', ')}`
        )
      }
      if (typeof key !== 'string' || key === '') {
        throw new TypeError(`${at}.${type} must be a non-empty string`)
      }
      return [type, key]
    })
  )
}

function asCaptchaSettings(raw: unknown, at: string): CaptchaSettings {
  const obj = asExactly(raw, FIELDS, at)
  const out: CaptchaSettings = {
    challengeCreationsPerSecond: asRates(
      obj.challengeCreationsPerSecond,
      `${at}.challengeCreationsPerSecond`
    ),
    challengePasswordsPerSecond: asRates(
      obj.challengePasswordsPerSecond,
      `${at}.challengePasswordsPerSecond`
    ),
    captchaSiteKeys: asKeys(obj.captchaSiteKeys, `${at}.captchaSiteKeys`),
    captchaSecrets: asKeys(obj.captchaSecrets, `${at}.captchaSecrets`)
  }
  for (const provider of PROVIDERS) {
    const named =
      provider in out.challengeCreationsPerSecond ||
      provider in out.challengePasswordsPerSecond
    if (named && out.captchaSiteKeys[provider] == null) {
      throw new TypeError(
        `${at}.captchaSiteKeys.${provider} is missing, and a rate map names ${provider}`
      )
    }
  }
  return out
}

/**
 * Checks a stack's modes, or throws a TypeError naming the first field that
 * is wrong. The login server reads a field of the wrong shape as an empty
 * map, with no error, which would turn CAPTCHA off; so the check is strict.
 */
export function asCaptchaModes(raw: unknown, name = 'captcha'): CaptchaModes {
  const obj = asExactly(raw, CAPTCHA_MODES, name)
  const mode = (key: CaptchaMode): CaptchaSettings =>
    asCaptchaSettings(obj[key], `${name}.${key}`)
  return {
    off: mode('off'),
    altcha: mode('altcha'),
    hcaptcha: mode('hcaptcha'),
    recaptcha: mode('recaptcha'),
    'procaptcha-pass': mode('procaptcha-pass'),
    'procaptcha-fail': mode('procaptcha-fail')
  }
}
