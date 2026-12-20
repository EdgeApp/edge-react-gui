import { describe, expect, it } from '@jest/globals'

import { DEVELOP_APP_ID } from '../../../core/appName'
import type { CheckpointOptions, EdgeE2eContext } from '../../../core/context'
import { CheckpointFailure } from '../../../core/result'
import { WELCOME_TEXT } from '../../../rigs/launch'
import { SIGN_IN_TEXT } from '../../../rigs/login'
import {
  FAKE_ACCOUNT,
  FAKE_KEY,
  type FakeTwoFactor,
  type FakeTwoFactorOptions,
  makeFakeTwoFactor
} from '../../../test/fakeTwoFactor'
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

interface Run extends FakeTwoFactor {
  /** The steps from the first call on, the peer's and each checkpoint among them. */
  steps: string[]
  /** The screen's texts as each checkpoint was taken. */
  screens: Record<string, string[]>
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
  const ctx = {
    device: () => device,
    platform: () => 'android',
    app: () => DEVELOP_APP_ID,
    cli: fake.cli,
    freshAccount: async () => FAKE_ACCOUNT,
    log: (line: string) => logs.push(line),
    checkpoint: async (id: string, opts: CheckpointOptions) => {
      screens[id] = [...device.screen]
      device.log.push({ command: 'checkpoint', params: { id } })
      for (const { absent, ...selector } of opts.expect ?? []) {
        if (absent === true) await device.assertNotVisible(selector)
        else await device.assertVisible(selector)
      }
    }
  } as unknown as EdgeE2eContext
  const error = await spec.scenarios
    .enableAndLogin(ctx)
    .then(() => undefined)
    .catch((error: unknown) => error)
  return { ...fake, steps: device.steps(), screens, logs, error }
}

/** The steps that tell the story: the peer's calls, the checkpoints and the 2FA taps. */
const story = (steps: string[]): string[] =>
  steps.filter(
    step =>
      /^(cli|checkpoint) /.test(step) ||
      /^tapOn .*(2FA|Deny|SKIP|2-Factor)/.test(step)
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
      'tapOn Show 2FA code',
      'tapOn Hide 2FA code',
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

  it('gives the key to one login alone, in its environment, and leaves it nowhere else', async () => {
    const { calls, device, logs, screens } = await run()
    const logins = calls.filter(({ args }) => args[0] === 'login-with-password')
    expect(logins.map(({ env }) => env)).toEqual([
      { EDGE_CLI_PASSWORD: FAKE_ACCOUNT.password },
      { EDGE_CLI_PASSWORD: FAKE_ACCOUNT.password, EDGE_CLI_OTP_KEY: FAKE_KEY },
      { EDGE_CLI_PASSWORD: FAKE_ACCOUNT.password }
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
