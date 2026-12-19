/**
 * @jest-environment node
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from '@jest/globals'

import { type FakeCouch, makeFakeCouch } from '../test/fakeCouch'
import {
  asCaptchaModes,
  CAPTCHA_MODES,
  type CaptchaMode,
  type CaptchaSettings,
  isCaptchaMode
} from './captcha'
import {
  type ControlDeps,
  restoreWorld,
  setCaptcha,
  UnitsNotReady
} from './routes'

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
      'a provider with no site key',
      modes => {
        modes.recaptcha.captchaSiteKeys = {}
      },
      'captcha.recaptcha.captchaSiteKeys.recaptcha is missing'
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

describe('setCaptcha', () => {
  const STORED = {
    _id: 'settings',
    syncApiKey: 'test-sync-key',
    ipApiKey: 'test-ip-key',
    ipValidationBypass: ['bG9naW4taWQtb25l # e2e tiny/user'],
    somethingNew: { kept: true }
  }
  let dir: string
  let couch: FakeCouch
  let deps: ControlDeps
  let restarted: string[]

  /** The stored document, without its revision. */
  const stored = (): Record<string, unknown> => {
    const { _rev, ...doc } = couch.winner('login-settings', 'settings') ?? {
      _id: 'none'
    }
    return doc
  }

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'captcha-test-'))
    mkdirSync(join(dir, 'worlds'))
    couch = makeFakeCouch()
    couch.seed('login-settings', {
      ...STORED,
      ...EXPECTED.off,
      _rev: '1-first'
    })
    restarted = []
    const unit = (name: string, port: number): any => ({
      name,
      unit: `edge-${name}`,
      port,
      logFile: join(dir, `${name}.log`)
    })
    deps = {
      config: {
        port: 8090,
        token: 'test-token',
        couchUrl: 'http://127.0.0.1:5984',
        worldsDir: join(dir, 'worlds'),
        units: [unit('login', 8010), unit('info', 8030)],
        captcha: asCaptchaModes(committed())
      },
      couch,
      unitState: async () => 'active',
      restartUnit: async name => {
        restarted.push(name)
      },
      probe: async () => true,
      sleep: async () => {}
    }
  })

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  it.each([...CAPTCHA_MODES])(
    '%s replaces the four fields, keeps the rest and restarts login alone',
    async mode => {
      const reply = await setCaptcha(deps, { mode })
      // The mode and the restart only: the document holds service keys.
      expect(reply).toEqual({
        status: 200,
        body: { mode, restarted: ['login'] }
      })
      expect(stored()).toEqual({ ...STORED, ...EXPECTED[mode] })
      expect(restarted).toEqual(['edge-login'])
    }
  )

  it('leaves nothing of the mode before', async () => {
    await setCaptcha(deps, { mode: 'hcaptcha' })
    await setCaptcha(deps, { mode: 'altcha' })
    expect(stored()).toEqual({ ...STORED, ...EXPECTED.altcha })
    for (const mode of CAPTCHA_MODES) {
      await setCaptcha(deps, { mode })
      await setCaptcha(deps, { mode: 'off' })
      expect(stored()).toEqual({ ...STORED, ...EXPECTED.off })
    }
  })

  it('writes the document of a stack that has none', async () => {
    deps.couch = couch = makeFakeCouch()
    await setCaptcha(deps, { mode: 'altcha' })
    expect(stored()).toEqual({ _id: 'settings', ...EXPECTED.altcha })
  })

  it('writes before the restart, and answers once the server does', async () => {
    let atRestart: unknown
    deps.restartUnit = async () => {
      atRestart = stored().challengeCreationsPerSecond
    }
    let probes = 0
    deps.probe = async () => ++probes > 2
    expect((await setCaptcha(deps, { mode: 'hcaptcha' })).status).toBe(200)
    expect(atRestart).toEqual({ hcaptcha: 0 })
    expect(probes).toBe(3)
  })

  it('rejects when the login server never answers', async () => {
    deps.probe = async () => false
    deps.readyTimeoutMs = 0
    await expect(setCaptcha(deps, { mode: 'altcha' })).rejects.toThrow(
      UnitsNotReady
    )
  })

  it.each([[{ mode: 'nope' }], [{}], [{ mode: 5 }], [null]])(
    'refuses %j, naming the modes, and changes nothing',
    async body => {
      const before = couch.winner('login-settings', 'settings')
      expect(await setCaptcha(deps, body)).toEqual({
        status: 400,
        body: {
          error:
            'mode must be one of off, altcha, hcaptcha, recaptcha, procaptcha-pass, procaptcha-fail'
        }
      })
      expect(couch.winner('login-settings', 'settings')).toEqual(before)
      expect(restarted).toEqual([])
    }
  )

  it('answers 404 on a stack with no modes', async () => {
    deps.config.captcha = undefined
    const before = couch.winner('login-settings', 'settings')
    expect(await setCaptcha(deps, { mode: 'altcha' })).toEqual({
      status: 404,
      body: { error: 'this stack has no CAPTCHA modes' }
    })
    expect(couch.winner('login-settings', 'settings')).toEqual(before)
    expect(restarted).toEqual([])
  })

  it('keeps the mode through a world restore', async () => {
    await setCaptcha(deps, { mode: 'recaptcha' })
    const loginId = 'c2Vjb25kLWxvZ2lu'
    const reply = await restoreWorld(deps, {
      world: 'tiny',
      files: {
        accounts: {
          world: 'tiny',
          accounts: [
            {
              role: 'user',
              username: 'fixture-user',
              password: 'fixture-pass',
              pin: '1111',
              ipValidation: 'bypass',
              loginId,
              loginIds: [loginId],
              repos: [],
              wallets: []
            }
          ]
        },
        couch: {}
      }
    })
    expect(reply.status).toBe(200)
    expect(stored()).toEqual({
      ...STORED,
      ...EXPECTED.recaptcha,
      ipValidationBypass: [
        ...STORED.ipValidationBypass,
        `${loginId} # e2e tiny/user`
      ]
    })
  })
})
