import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest
} from '@jest/globals'

import { DEVELOP_APP_ID } from '../../../core/appName'
import type { CheckpointOptions, EdgeE2eContext } from '../../../core/context'
import { CheckpointFailure } from '../../../core/result'
import { WELCOME_TEXT } from '../../../rigs/launch'
import { SIGN_IN_TEXT } from '../../../rigs/login'
import { FRESH_ACCOUNT } from '../../../test/fakePeer'
import {
  FAKE_KEY,
  type FakeTwoFactor,
  type FakeTwoFactorOptions,
  KEY_ROW_POINT,
  makeFakeTwoFactor
} from '../../../test/fakeTwoFactor'
import { settle } from '../../../test/settle'
import spec from './otp.e2e'

/** Every text and id the scenario meets up to Settings. */
const SIGN_IN_SCREEN = [
  WELCOME_TEXT,
  SIGN_IN_TEXT,
  'usernameFormField.textInput',
  'passwordFormField.textInput',
  'sideMenuButton',
  'Close drawer'
]

beforeEach(() => {
  jest.useFakeTimers()
})
afterEach(() => {
  jest.useRealTimers()
})

interface Run extends FakeTwoFactor {
  /** The steps from the first call on, the peer's and each checkpoint among them. */
  steps: string[]
  /** The screen's texts as each checkpoint was taken. */
  screens: Record<string, string[]>
  /** What each checkpoint was asked to show. */
  checkpoints: Record<string, CheckpointOptions>
  logs: string[]
  /** What ended the scenario, if it failed. */
  error: unknown
}

async function run(options: FakeTwoFactorOptions = {}): Promise<Run> {
  const fake = makeFakeTwoFactor(
    { start: 'settings', ...options },
    SIGN_IN_SCREEN
  )
  const { device } = fake
  const logs: string[] = []
  const screens: Run['screens'] = {}
  const checkpoints: Run['checkpoints'] = {}
  const ctx = {
    device: () => device,
    platform: () => 'android',
    app: () => DEVELOP_APP_ID,
    cli: fake.cli,
    freshAccount: async () => FRESH_ACCOUNT,
    log: (line: string) => logs.push(line),
    checkpoint: async (id: string, opts: CheckpointOptions) => {
      screens[id] = [...device.screen]
      checkpoints[id] = opts
      device.log.push({ command: 'checkpoint', params: { id } })
      for (const { absent, ...selector } of opts.expect ?? []) {
        if (absent === true) await device.assertNotVisible(selector)
        else await device.assertVisible(selector)
      }
    }
  } as unknown as EdgeE2eContext
  const error = await settle(
    spec.scenarios
      .enableAndLogin(ctx)
      .then(() => undefined)
      .catch((error: unknown) => error)
  )
  return { ...fake, steps: device.steps(), screens, checkpoints, logs, error }
}

/** The steps that tell the story: the peer's calls, the checkpoints and the 2FA taps. */
const story = (steps: string[]): string[] =>
  steps.filter(
    step =>
      /^(cli|checkpoint) /.test(step) ||
      /^tapOn .*(2FA|Deny|SKIP|2-Factor)/.test(step) ||
      step === `tapOn ${KEY_ROW_POINT}`
  )

describe('the 2FA spec', () => {
  it('turns 2FA on, keeps the peer out, lets it in with the key, and turns 2FA off', async () => {
    const { steps, error } = await run()
    expect(error).toBeUndefined()
    const forget = ['cli account-info', 'cli logout', 'cli forget-account']
    expect(story(steps)).toEqual([
      // The peer made the account, so it holds its login until it forgets it:
      ...forget,
      'tapOn Set Up 2-Factor Security',
      'tapOn Enable 2FA',
      // The key shows, and goes again:
      `tapOn ${KEY_ROW_POINT}`,
      `tapOn ${KEY_ROW_POINT}`,
      'checkpoint two-factor-on',
      'cli login-with-password',
      'checkpoint two-factor-alert',
      'tapOn ^Deny$',
      'tapOn ^SKIP$',
      'tapOn ^SKIP$',
      'cli login-with-password',
      'cli account-info',
      ...forget,
      'tapOn Disable 2FA',
      'tapOn ^Disable 2FA$',
      'checkpoint two-factor-off',
      'cli login-with-password',
      'cli account-info'
    ])
  })

  it('proves at its checkpoints that the key is off the screen, and which state 2FA is in', async () => {
    const { checkpoints } = await run()
    const on = 'phone'
    expect(checkpoints).toEqual({
      'two-factor-on': {
        on,
        expect: [
          { text: '2FA is enabled' },
          { text: 'Show 2FA code' },
          { text: 'Disable 2FA' },
          { text: 'Hide 2FA code', absent: true }
        ]
      },
      'two-factor-alert': {
        on,
        expect: [
          { text: 'A new device would like to log in to your account.' },
          { text: '^Deny$' }
        ]
      },
      'two-factor-off': {
        on,
        expect: [
          { text: 'Protect your account with 2FA' },
          { text: 'Enable 2FA' },
          { text: 'Show 2FA code', absent: true }
        ]
      }
    })
  })

  it("confirms in the modal, not on the scene's own button behind it", async () => {
    const { device } = await run()
    const confirm = device.log.find(
      ({ command, params }) =>
        command === 'tapOn' &&
        (params as { text?: string }).text === '^Disable 2FA$'
    )
    expect(confirm?.params).toMatchObject({
      below: { text: expect.stringContaining('2FA is recommended') }
    })
  })

  it('gives the key to one login alone, in its environment, and leaves it nowhere else', async () => {
    const { calls, device, logs, screens } = await run()
    const logins = calls.filter(({ args }) => args[0] === 'login-with-password')
    expect(logins.map(({ env }) => env)).toEqual([
      { EDGE_CLI_PASSWORD: FRESH_ACCOUNT.password },
      { EDGE_CLI_PASSWORD: FRESH_ACCOUNT.password, EDGE_CLI_OTP_KEY: FAKE_KEY },
      { EDGE_CLI_PASSWORD: FRESH_ACCOUNT.password }
    ])
    expect(JSON.stringify(calls.map(({ args }) => args))).not.toContain(
      FAKE_KEY
    )
    // No checkpoint, whose screenshot is kept, is taken while the key shows:
    expect(Object.keys(screens)).toEqual([
      'two-factor-on',
      'two-factor-alert',
      'two-factor-off'
    ])
    expect(JSON.stringify([screens, device.log, logs])).not.toContain(FAKE_KEY)
  })

  it('fails the app when the server lets the peer in without the key', async () => {
    const { error, steps } = await run({ serverIgnoresTwoFactor: true })
    expect(error).toBeInstanceOf(CheckpointFailure)
    expect(String(error)).toContain('signed in without the 2FA key')
    expect(steps).not.toContain('checkpoint two-factor-alert')
  })

  it('fails the app when the alert never comes', async () => {
    const { error, steps, device } = await run({ noAlert: true })
    expect(error).toMatchObject({
      code: 'COMMAND_FAILED',
      message: expect.stringContaining('A new device would like to log in')
    })
    expect(steps).not.toContain('checkpoint two-factor-alert')
    // Longer than the 30 s between the phone's looks at the server:
    expect(device.log.slice(-1)[0].params).toMatchObject({ timeout: 90000 })
  })

  it('fails the app when 2FA goes off on the phone alone', async () => {
    const { error } = await run({ serverKeepsTwoFactor: true })
    expect(error).toBeInstanceOf(CheckpointFailure)
    expect(String(error)).toContain('OTP_REQUIRED')
  })

  it('fails the app when a login lands in an account of the other kind', async () => {
    for (const [nth, message] of [
      [2, 'signed in with the 2FA key is not in an account with 2FA on'],
      [4, 'signed in by password alone is not in an account with 2FA off']
    ] as const) {
      const { error } = await run({ wrongInfoCall: nth })
      expect(error).toBeInstanceOf(CheckpointFailure)
      expect(String(error)).toContain(message)
    }
  })
})
