import { describe, expect, it } from '@jest/globals'

import { DEVELOP_APP_ID, PRODUCTION_APP_ID } from '../../../core/appName'
import type { CheckpointOptions, EdgeE2eContext } from '../../../core/context'
import { WELCOME_TEXT } from '../../../rigs/launch'
import { SIGN_IN_TEXT } from '../../../rigs/login'
import { type FakeDevice, makeFakeDevice } from '../../../test/fakeDevice'
import spec from './camera.e2e'

const DENY = '^Don.t [Aa]llow$'
const DENIED_TEXT = 'To scan a QR Code, please enable Camera access in Settings'

/** Every text and id the scenario meets up to the settings, by screen. */
const SCREEN = [
  WELCOME_TEXT,
  SIGN_IN_TEXT,
  'usernameFormField.textInput',
  'passwordFormField.textInput',
  'sideMenuButton',
  'Close drawer',
  'Scan QR',
  DENY,
  DENIED_TEXT,
  'Open Settings'
]

interface Run {
  device: FakeDevice
  /** The device steps from the side menu on, and each checkpoint by its id. */
  steps: string[]
  checkpoints: Record<string, CheckpointOptions>
  /** What ended the scenario, if it failed. */
  error: unknown
  logs: string[]
}

/**
 * Runs the scenario, its checkpoints looking at the fake's screen. With
 * `homeFails`, the phone refuses the Home key that ends it.
 */
async function run(
  platform: 'ios' | 'android',
  screen: string[],
  appId: string = DEVELOP_APP_ID,
  homeFails: boolean = false
): Promise<Run> {
  const device = makeFakeDevice({ screen })
  if (homeFails) {
    const pressKey = device.pressKey.bind(device)
    device.pressKey = async (...args) => {
      const result = await pressKey(...args)
      if (device.steps().slice(-1)[0] === 'pressKey Home') {
        throw new Error('Home refused')
      }
      return result
    }
  }
  const logs: string[] = []
  const checkpoints: Run['checkpoints'] = {}
  const ctx = {
    device: () => device,
    platform: () => platform,
    app: () => appId,
    account: () => ({ username: 'hello', password: 'password' }),
    log: (line: string) => logs.push(line),
    checkpoint: async (id: string, opts: CheckpointOptions) => {
      checkpoints[id] = opts
      device.log.push({ command: 'checkpoint', params: { id } })
      for (const { absent, ...selector } of opts.expect ?? []) {
        if (absent === true) await device.assertNotVisible(selector)
        else await device.assertVisible(selector)
      }
    }
  } as unknown as EdgeE2eContext
  const error = await spec.scenarios
    .deniedThenSettings(ctx)
    .catch((error: unknown) => error)
  const all = device.steps()
  return {
    device,
    steps: all.slice(all.indexOf('tapOn Scan QR')),
    checkpoints,
    error,
    logs
  }
}

describe('the camera permission spec', () => {
  it.each<['ios' | 'android', string, string, string]>([
    ['ios', DEVELOP_APP_ID, '^Edge Develop$', '^Camera$'],
    ['android', DEVELOP_APP_ID, '^Edge Develop$', '^App info$'],
    ['ios', PRODUCTION_APP_ID, '^Edge$', '^Camera$'],
    ['android', PRODUCTION_APP_ID, '^Edge$', '^App info$']
  ])(
    'denies the camera, then reaches the settings of the app on %s (%s)',
    async (platform, appId, name, row) => {
      const { steps, checkpoints, device, error } = await run(
        platform,
        [...SCREEN, name, row],
        appId
      )
      expect(error).toBeUndefined()
      expect(steps).toEqual([
        'tapOn Scan QR',
        'checkpoint camera-asked',
        `assertVisible ${DENY}`,
        `tapOn ${DENY}`,
        'assertVisible Open Settings',
        'checkpoint camera-denied',
        `assertVisible ${DENIED_TEXT}`,
        'assertVisible Open Settings',
        'assertNotVisible ^Scan QR Code$',
        'tapOn Open Settings',
        'checkpoint system-settings',
        `assertVisible ${name}`,
        `assertVisible ${row}`,
        'pressKey Home'
      ])
      // Only the phone's own screens leave the app-in-front check out:
      expect(checkpoints['camera-asked'].systemScreen).toBe(true)
      expect(checkpoints['camera-denied'].systemScreen).toBeUndefined()
      expect(checkpoints['system-settings'].systemScreen).toBe(true)
      // The camera is unasked when the scanner opens, and the denial is no
      // optional step:
      expect(
        device.log.find(({ command }) => command === 'launchApp')?.params
      ).toEqual({ appId, permissions: { camera: 'unset' } })
      expect(
        device.log.find(
          ({ command, params }) =>
            command === 'tapOn' && (params as { text?: string }).text === DENY
        )?.params
      ).not.toHaveProperty('optional')
    }
  )

  it('fails when the prompt never shows, and leaves the home screen', async () => {
    const { steps, error } = await run(
      'android',
      SCREEN.filter(text => text !== DENY)
    )
    expect(error).toMatchObject({ code: 'COMMAND_FAILED' })
    expect(steps).toEqual([
      'tapOn Scan QR',
      'checkpoint camera-asked',
      `assertVisible ${DENY}`,
      'pressKey Home'
    ])
  })

  it('keeps its own error when the Home key fails too', async () => {
    const { steps, error, logs } = await run(
      'android',
      SCREEN.filter(text => text !== DENY),
      DEVELOP_APP_ID,
      true
    )
    expect(error).toMatchObject({
      code: 'COMMAND_FAILED',
      message: expect.stringContaining(`${DENY} is not visible`)
    })
    expect(steps.slice(-1)).toEqual(['pressKey Home'])
    expect(logs).toEqual(['cleanup failed: Home refused'])
  })

  it('fails on the Home key alone after its checks have passed', async () => {
    const { checkpoints, error } = await run(
      'ios',
      [...SCREEN, '^Edge Develop$', '^Camera$'],
      DEVELOP_APP_ID,
      true
    )
    expect(error).toEqual(new Error('Home refused'))
    expect(Object.keys(checkpoints)).toContain('system-settings')
  })

  it('fails when the scanner opens after the denial', async () => {
    const { steps, error } = await run('ios', [...SCREEN, '^Scan QR Code$'])
    expect(error).toMatchObject({ code: 'COMMAND_FAILED' })
    expect(steps.slice(-2)).toEqual([
      'assertNotVisible ^Scan QR Code$',
      'pressKey Home'
    ])
  })

  it("fails on settings that are not the app's own page", async () => {
    const { steps, error } = await run('ios', [...SCREEN, '^Camera$'])
    expect(error).toMatchObject({ code: 'COMMAND_FAILED' })
    expect(steps.slice(-2)).toEqual([
      'assertVisible ^Edge Develop$',
      'pressKey Home'
    ])
  })
})
