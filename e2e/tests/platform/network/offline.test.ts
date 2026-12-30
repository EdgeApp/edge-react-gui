import { beforeEach, describe, expect, it, jest } from '@jest/globals'

import type { CheckpointOptions, EdgeE2eContext } from '../../../core/context'
import type { AppSwitch } from '../../../core/network'
import { CheckpointFailure, HarnessError } from '../../../core/result'
import { relaunchToPin, signInAs, typePin } from '../../../rigs/savedAccounts'
import { fakeServerLog } from '../../../test/fakeControl'
import { FRESH_ACCOUNT } from '../../../test/fakePeer'
import { LOG_HOSTS, logLine } from '../../../test/fakeWebLog'
import spec from './offline.e2e'

jest.mock('../../../rigs/launch', () => ({ launchCleared: jest.fn() }))
jest.mock('../../../rigs/login', () => ({ signInWithPassword: jest.fn() }))
jest.mock('../../../rigs/modals', () => ({
  dismissModals: jest.fn(),
  dismissSurvey: jest.fn()
}))
jest.mock('../../../rigs/savedAccounts', () => ({
  exitPin: jest.fn(),
  outlastSceneSave: jest.fn(),
  relaunchToPin: jest.fn(),
  requireNoBiometrics: jest.fn(),
  signInAs: jest.fn(),
  typePin: jest.fn()
}))

const REFUSED =
  'Unable to connect. You may still log into your account with username and password.'

interface Bench {
  ctx: EdgeE2eContext
  steps: string[]
  log: string[]
  /** What the phone shows. */
  texts: string[]
  options: Record<string, CheckpointOptions>
}

function bench(platform: 'android' | 'ios' = 'ios'): Bench {
  const steps: string[] = []
  const log: string[] = []
  const texts: string[] = [REFUSED]
  const options: Bench['options'] = {}
  const device = {
    hierarchy: async () => ({
      children: texts.map(text => ({
        text,
        id: text.startsWith('Alert!') ? 'alertDropdownClose' : undefined
      }))
    }),
    tapOn: async ({ text }: { text?: string }) => {
      steps.push(`tap ${text}`)
    },
    killApp: async () => {
      steps.push('kill')
    },
    launchApp: async () => {
      steps.push('launch')
    }
  }
  const serverLog = fakeServerLog(() => log.join('\n'))
  const network = {
    cut: async () => {
      steps.push('cut')
      return (await serverLog('caddy', 'end')).to
    },
    restore: async () => {
      steps.push('restore')
      // The app reaches the stack again by itself:
      log.push(logLine('sync', platform === 'ios' ? undefined : 'okhttp/4'))
    },
    proveReached: async ({ stop, start }: AppSwitch) => {
      steps.push('prove')
      await stop()
      await start()
    }
  }
  const ctx = {
    device: () => device,
    account: () => ({ ...FRESH_ACCOUNT, pin: '1234' }),
    app: () => 'edge',
    platform: () => platform,
    network: () => network,
    log: () => {},
    checkpoint: async (name: string, opts: CheckpointOptions) => {
      steps.push(`checkpoint ${name}`)
      options[name] = opts
    },
    stack: { name: 'p07', hosts: LOG_HOSTS, control: { serverLog } }
  } as unknown as EdgeE2eContext
  return { ctx, steps, log, texts, options }
}

const run = async (b: Bench): Promise<void> => {
  await spec.scenarios.loginAndRecover(b.ctx)
}

beforeEach(() => {
  jest.mocked(relaunchToPin).mockReset()
  jest.mocked(signInAs).mockReset()
  jest.mocked(typePin).mockReset()
})

describe('platform/network/offline', () => {
  const CUT_AND_BACK = [
    'tap ^Assets$',
    'checkpoint online',
    // No request of a stopped app is under way at the cut:
    'kill',
    'cut',
    'checkpoint pin-refused',
    'checkpoint signed-in-offline',
    'restore',
    // The cleanup's, which is safe with none:
    'restore',
    'checkpoint back-online'
  ]

  it('proves only an iPhone to be where it was, as the last step', async () => {
    const iphone = bench()
    await run(iphone)
    expect(iphone.steps).toEqual([...CUT_AND_BACK, 'prove', 'kill', 'launch'])
    const android = bench('android')
    await run(android)
    expect(android.steps).toEqual(CUT_AND_BACK)
  })

  it('lets a late "No Internet connection" show on an iPhone alone', async () => {
    for (const [platform, allowed] of [
      ['ios', 'No Internet connection'],
      ['android', undefined]
    ] as const) {
      const b = bench(platform)
      await run(b)
      expect(b.options['signed-in-offline'].allowError).toBe(allowed)
      expect(b.options['back-online'].allowError).toBeUndefined()
    }
  })

  it('blames no app that was heard during the cut, whichever step fails', async () => {
    const heard = async (b: Bench): Promise<void> => {
      b.log.push(logLine('login'))
      throw new CheckpointFailure('no such screen')
    }
    for (const step of [relaunchToPin, typePin, signInAs]) {
      const b = bench()
      jest.mocked(step).mockImplementationOnce(async () => {
        await heard(b)
      })
      await expect(run(b)).rejects.toBeInstanceOf(HarnessError)
      expect(b.steps.slice(-1)).toEqual(['restore'])
    }
  })

  it('looks at the log before it judges a dropdown', async () => {
    const b = bench()
    jest.mocked(signInAs).mockImplementationOnce(async () => {
      b.texts.push('Alert! Timed out')
      b.log.push(logLine('login'))
    })
    await expect(run(b)).rejects.toBeInstanceOf(HarnessError)
    // With a silent log, the dropdown is the app's failure:
    const silent = bench()
    jest.mocked(signInAs).mockImplementationOnce(async () => {
      silent.texts.push('Alert! Timed out')
    })
    await expect(run(silent)).rejects.toThrow(/Alert! Timed out/)
  })

  it('restores the network after a failure, whose error stays', async () => {
    const b = bench()
    const failed = new CheckpointFailure('no PIN screen')
    jest.mocked(relaunchToPin).mockRejectedValueOnce(failed)
    b.ctx.network().restore = async () => {
      b.steps.push('restore')
      throw new HarnessError('Mason could not restore')
    }
    await expect(run(b)).rejects.toBe(failed)
    expect(b.steps.slice(-2)).toEqual(['cut', 'restore'])
  })
})
