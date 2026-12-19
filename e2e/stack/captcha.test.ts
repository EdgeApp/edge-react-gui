/**
 * @jest-environment node
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, it } from '@jest/globals'

import {
  asCaptchaModes,
  CAPTCHA_MODES,
  type CaptchaMode,
  type CaptchaSettings,
  isCaptchaMode
} from './captcha'

const committed = (): any =>
  JSON.parse(
    readFileSync(
      join(__dirname, '..', 'fixtures', 'stack', 'captcha.json'),
      'utf8'
    )
  )

const settings = (
  rates: Record<string, number>,
  captchaSiteKeys: Record<string, string> = {},
  captchaSecrets: Record<string, string> = {}
): CaptchaSettings => ({
  challengeCreationsPerSecond: rates,
  challengePasswordsPerSecond: rates,
  captchaSiteKeys,
  captchaSecrets
})

/** What each mode must be; the keys are the providers' published test keys. */
const EXPECTED: Record<CaptchaMode, CaptchaSettings> = {
  off: settings({ altcha: 1000000000 }),
  altcha: settings({ altcha: 0 }),
  hcaptcha: settings(
    { hcaptcha: 0 },
    { hcaptcha: '10000000-ffff-ffff-ffff-000000000001' },
    { hcaptcha: '0x0000000000000000000000000000000000000000' }
  ),
  recaptcha: settings(
    { recaptcha: 0 },
    { recaptcha: '6LeIxAcTAAAAAJcZVRqyHh71UMIEGNQ_MXjiZKhI' },
    { recaptcha: '6LeIxAcTAAAAAGG-vFI1TnRWxMZNFuojJ4WifJWe' }
  ),
  'procaptcha-pass': settings(
    { procaptcha: 0 },
    { procaptcha: '5EARALUe4HXQwKo5KanZSGGKqJV4VTaytpezFwv8ZHbZewmh' }
  ),
  'procaptcha-fail': settings(
    { procaptcha: 0 },
    { procaptcha: '5ETtechmZkn3CUVeJX7Z511oiuiu742aHLm91D5ZZw4fqoAG' }
  )
}

describe('asCaptchaModes', () => {
  it("accepts the committed captcha.json, each mode the design's", () => {
    expect(asCaptchaModes(committed())).toEqual(EXPECTED)
    expect(Object.keys(EXPECTED).sort()).toEqual([...CAPTCHA_MODES].sort())
  })

  it.each<[string, (modes: any) => unknown, string]>([
    ['no object', () => null, 'captcha must be an object'],
    ['an array', () => [], 'captcha must be an object'],
    [
      'a missing mode',
      modes => {
        delete modes.altcha
      },
      'captcha.altcha is missing'
    ],
    [
      'an extra mode',
      modes => {
        modes.on = modes.off
      },
      'captcha.on is not one of off, altcha, hcaptcha'
    ],
    [
      'a missing field',
      modes => {
        delete modes.off.captchaSecrets
      },
      'captcha.off.captchaSecrets is missing'
    ],
    [
      'an extra field',
      modes => {
        modes.off.captchaKeys = {}
      },
      'captcha.off.captchaKeys is not one of'
    ],
    [
      'an empty rate map',
      modes => {
        modes.off.challengeCreationsPerSecond = {}
      },
      'captcha.off.challengeCreationsPerSecond must name a challenge type'
    ],
    [
      'an unknown challenge type',
      modes => {
        modes.off.challengePasswordsPerSecond = { turnstile: 0 }
      },
      'captcha.off.challengePasswordsPerSecond.turnstile is not one of altcha'
    ],
    [
      'a negative rate',
      modes => {
        modes.altcha.challengeCreationsPerSecond.altcha = -1
      },
      'captcha.altcha.challengeCreationsPerSecond.altcha must be a finite'
    ],
    [
      'a rate that is not finite',
      modes => {
        modes.altcha.challengePasswordsPerSecond.altcha = Infinity
      },
      'captcha.altcha.challengePasswordsPerSecond.altcha must be a finite'
    ],
    [
      'a rate that is no number',
      modes => {
        modes.altcha.challengePasswordsPerSecond.altcha = '0'
      },
      'captcha.altcha.challengePasswordsPerSecond.altcha must be a finite'
    ],
    [
      'an empty key',
      modes => {
        modes.hcaptcha.captchaSecrets.hcaptcha = ''
      },
      'captcha.hcaptcha.captchaSecrets.hcaptcha must be a non-empty string'
    ],
    [
      'a key under no provider',
      modes => {
        modes.altcha.captchaSiteKeys = { altcha: 'k' }
      },
      'captcha.altcha.captchaSiteKeys.altcha is not one of hcaptcha'
    ],
    [
      'a sign-up provider with no site key',
      modes => {
        modes.off.challengeCreationsPerSecond = { recaptcha: 0 }
      },
      'captcha.off.captchaSiteKeys.recaptcha is missing'
    ],
    [
      'a password login provider with no site key',
      modes => {
        modes.off.challengePasswordsPerSecond = { hcaptcha: 0 }
      },
      'captcha.off.captchaSiteKeys.hcaptcha is missing'
    ]
  ])('refuses %s, naming the field', (_name, edit, message) => {
    const modes = committed()
    const replaced = edit(modes)
    const raw = replaced === undefined ? modes : replaced
    expect(() => asCaptchaModes(raw)).toThrow(TypeError)
    expect(() => asCaptchaModes(raw)).toThrow(message)
  })

  it('knows its own mode names', () => {
    for (const mode of CAPTCHA_MODES) expect(isCaptchaMode(mode)).toBe(true)
    for (const raw of ['nope', '', 5, null, undefined]) {
      expect(isCaptchaMode(raw)).toBe(false)
    }
  })
})
