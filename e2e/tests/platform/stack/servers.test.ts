import { describe, expect, it, jest } from '@jest/globals'

import type { EdgeE2eContext } from '../../../core/context'
import type { ControlClient } from '../../../core/control'
import { HarnessError } from '../../../core/result'
import spec from './servers.e2e'

// The scenarios' device steps do nothing here; only their stack calls are
// under test:
jest.mock('../../../rigs/launch', () => ({
  ...jest.requireActual<object>('../../../rigs/launch'),
  launchCleared: jest.fn(async () => {})
}))
jest.mock('../../../rigs/login', () => ({
  ...jest.requireActual<object>('../../../rigs/login'),
  signInWithPassword: jest.fn(async () => {})
}))
jest.mock('../../../rigs/modals', () => ({
  ...jest.requireActual<object>('../../../rigs/modals'),
  dismissModals: jest.fn(async () => {})
}))

// A test may not import the stack's own modules, so its document type
// comes from the control client's:
type CouchDoc = Awaited<ReturnType<ControlClient['find']>>[number]

const LOGIN_ID = 'bG9naW4='

function contextOf(
  control: Partial<ControlClient>,
  logs: string[] = []
): EdgeE2eContext & { checkpoint: jest.Mock } {
  return {
    device: () => ({}),
    platform: () => 'android',
    account: () => ({ role: 'user', loginId: LOGIN_ID }),
    stack: { name: 'p01', hosts: {}, control },
    composition: { 'edge-exchange-plugins': 'paul/e2eTesting' },
    checkpoint: jest.fn(async () => {}),
    log: (line: string) => logs.push(line)
  } as unknown as EdgeE2eContext & { checkpoint: jest.Mock }
}

describe('the stack servers spec', () => {
  it.each(['prices', 'history', 'markets', 'swapQuote', 'pushReal'])(
    '%s clears the fixed rates when setting them fails after the write',
    async scenario => {
      // The route writes the rates, then a restart that never answers fails:
      const setFixedRates = jest.fn(async (rates: unknown) => {
        if (rates != null) throw new Error('UnitsNotReady')
      })
      const ctx = contextOf({
        setFixedRates,
        setCoinrank: jest.fn(async () => {}),
        removeDocs: jest.fn(async () => {}),
        // pushReal reads the login's earlier push devices before it sets
        // the rates:
        find: jest.fn(async () => [])
      })
      await expect(spec.scenarios[scenario](ctx)).rejects.toThrow(
        'UnitsNotReady'
      )
      expect(setFixedRates).toHaveBeenLastCalledWith(null)
    }
  )

  it('push fails the app when this launch’s device registers with no token', async () => {
    // The app got no token from Firebase, so it registers its device with
    // '' once it is up, and the push server captures a push to it as
    // skipped:
    let deviceReads = 0
    const captures: CouchDoc[] = []
    const find = jest.fn(async (db: string): Promise<CouchDoc[]> => {
      if (db === 'push-captures') return [...captures]
      return ++deviceReads > 1
        ? [{ _id: 'this', loginIds: [LOGIN_ID], deviceToken: '' }]
        : []
    })
    const notifyPush = jest.fn(async () => {
      captures.push({
        _id: 'this-push',
        loginId: LOGIN_ID,
        title: 'E2E push',
        deviceId: 'this',
        outcome: 'skipped',
        reason: 'no-token',
        hasToken: false
      })
      return { status: 200 }
    })
    const ctx = contextOf({ find, notifyPush })

    // jestSetup fakes the timers, so the poll's waits are run here:
    const done = spec.scenarios.push(ctx).catch((error: unknown) => error)
    await jest.advanceTimersByTimeAsync(58000)
    // The device poll's own failure, the app's (`pollPushDevice`):
    expect(((await done) as Error).message).toBe(
      'No push device with a token for the login within 58 s: device this registered with no token, as the app does when Firebase gives it none'
    )
    expect(notifyPush).not.toHaveBeenCalled()
  })

  it('push checks this launch’s device and its capture on a reused stack', async () => {
    const title = 'E2E push'
    const capture = (_id: string, deviceId: string): CouchDoc => ({
      _id,
      loginId: LOGIN_ID,
      title,
      deviceId,
      outcome: 'captured',
      hasToken: true
    })
    // An earlier run left its device, still holding the login, and its
    // capture; this launch's device registers once the app is up:
    const devices: CouchDoc[] = [
      { _id: 'earlier', loginIds: [LOGIN_ID], deviceToken: 'old-token' }
    ]
    const captures: CouchDoc[] = [capture('earlier-run', 'earlier')]
    let deviceReads = 0
    let captureReads = 0
    const find = jest.fn(async (db: string): Promise<CouchDoc[]> => {
      if (db === 'push-devices') {
        if (++deviceReads === 2) {
          devices.push({
            _id: 'this',
            loginIds: [LOGIN_ID],
            deviceToken: 'fake-token'
          })
        }
        return [...devices]
      }
      // The push is captured for the earlier device first, and for this
      // launch's on a later read:
      if (++captureReads === 2) captures.push(capture('this-run', 'this'))
      return [...captures]
    })
    const notifyPush = jest.fn(async () => {
      captures.push(capture('this-push', 'earlier'))
      return { status: 200 }
    })
    const logs: string[] = []
    const ctx = contextOf({ find, notifyPush }, logs)

    // jestSetup fakes the timers, so the poll's two-second wait is run here:
    const done = spec.scenarios.push(ctx)
    await jest.advanceTimersByTimeAsync(2000)
    await done
    expect(logs).toContain('push device this holds the login')
    expect(ctx.checkpoint).toHaveBeenCalledWith('push-captured', {
      on: 'phone'
    })
  })

  /**
   * pushReal on a stack where this launch's device registers once the app
   * is up, with its Bitcoin alert, and the push server's units log `logs`
   * once the price has moved. The cleanup calls are `cleanup`'s.
   */
  function pushRealContext(
    logs: Record<string, string>,
    cleanup: Pick<ControlClient, 'removeDocs' | 'setFixedRates'>,
    runLog: string[],
    phone: Partial<FakePhone> = {}
  ): EdgeE2eContext & { checkpoint: jest.Mock } {
    const { platform = 'android', steps = [], looks = [] } = phone
    let deviceReads = 0
    const find = jest.fn(async (db: string): Promise<CouchDoc[]> => {
      if (db === 'push-devices') {
        return ++deviceReads === 1
          ? []
          : [{ _id: 'mine', loginIds: [LOGIN_ID], deviceToken: 'fake-token' }]
      }
      return [
        {
          _id: 'alert',
          trigger: {
            type: 'price-change',
            pluginId: 'bitcoin',
            hourlyChange: 3
          }
        }
      ]
    })
    const serverLog = jest.fn(async (unit: string, since?: number | 'end') =>
      since === 'end'
        ? { from: 0, to: 7, text: '' }
        : { from: 7, to: 15, text: logs[unit] ?? '' }
    )
    const ctx = contextOf(
      {
        ...cleanup,
        find,
        serverLog,
        putDocs: jest.fn(async () => {})
      } as unknown as Partial<ControlClient>,
      runLog
    )
    let look = 0
    ctx.device = (() => ({
      pressKey: async (params: unknown) => {
        steps.push({ pressKey: params })
      },
      swipe: async (params: unknown) => {
        steps.push({ swipe: params })
      },
      waitForAnimationToEnd: async () => {
        steps.push('settled')
      },
      // Each read shows the next look's texts; past the list, the alert. A
      // look at the shade and one at the home screen read alike:
      hierarchy: async () => {
        const texts = looks[look++] ?? [ALERT]
        steps.push({ look: texts })
        return { children: texts.map(text => ({ text })) }
      }
    })) as unknown as EdgeE2eContext['device']
    ctx.platform = (() => platform) as EdgeE2eContext['platform']
    ctx.checkpoint.mockImplementation(async (id: unknown) => {
      steps.push(id)
    })
    return ctx
  }

  interface FakePhone {
    platform: 'android' | 'ios'
    /** Each device step, in order. */
    steps: unknown[]
    /** The texts each read of the screen shows. */
    looks: string[][]
  }

  // The notification as a phone lists it, and the moves around it:
  const ALERT = '📈 Bitcoin (BTC) is up +6% to $10,600 in the last hour.'
  const HOME = { pressKey: { key: 'Home' } }
  const DOWN_IOS = { swipe: { start: '10%, 0%', end: '10%, 70%' } }
  const UP_IOS = { swipe: { start: '50%, 99%', end: '50%, 20%' } }
  const CLEAN = {
    setFixedRates: jest.fn(async () => {}),
    removeDocs: jest.fn(async () => {})
  }

  const SENT = {
    'push-price-change': 'Sending price change\n',
    'push-publish': 'Send to device: mine\n'
  }

  // The price-change daemon never decides, and nothing is published:
  const NO_SEND = { 'push-price-change': 'started\n' }

  it('pushReal blames the stack, quoting its push logs, when no push is sent', async () => {
    const setFixedRates = jest.fn(async () => {})
    const removeDocs = jest.fn(async () => {})
    const logs: string[] = []
    const ctx = pushRealContext(NO_SEND, { setFixedRates, removeDocs }, logs)

    // jestSetup fakes the timers, so the polls' waits are run here:
    const done = spec.scenarios.pushReal(ctx).catch((error: unknown) => error)
    await jest.advanceTimersByTimeAsync(2000 + 58000)
    const error = await done
    expect(error).toBeInstanceOf(HarnessError)
    expect((error as Error).message).toContain(
      'No push sent to the device by the publish daemon within 58 s'
    )
    expect((error as Error).message).toContain(
      'push-price-change logged neither "Sending price change" nor "Failed event"'
    )
    expect(logs).toContain('push-price-change log:\nstarted\n')
    expect(setFixedRates).toHaveBeenLastCalledWith(null)
    expect(removeDocs).toHaveBeenCalled()
  })

  it('pushReal keeps its own error, and runs every cleanup step, when its cleanup fails too', async () => {
    const setFixedRates = jest.fn(async (rates: unknown) => {
      if (rates == null) throw new Error('UnitsNotReady')
    })
    const removeDocs = jest.fn(async () => {
      throw new Error('POST /couch/remove: 502')
    })
    const logs: string[] = []
    const ctx = pushRealContext(NO_SEND, { setFixedRates, removeDocs }, logs)

    const done = spec.scenarios.pushReal(ctx).catch((error: unknown) => error)
    await jest.advanceTimersByTimeAsync(2000 + 58000)
    const error = await done
    expect(error).toBeInstanceOf(HarnessError)
    expect((error as Error).message).toContain(
      'No push sent to the device by the publish daemon within 58 s'
    )
    expect(logs).toContain('cleanup failed: POST /couch/remove: 502')
    expect(logs).toContain('cleanup failed: UnitsNotReady')
    expect(setFixedRates).toHaveBeenLastCalledWith(null)
  })

  it('pushReal fails on a cleanup step that fails after it passed', async () => {
    const setFixedRates = jest.fn(async (rates: unknown) => {
      if (rates == null) throw new Error('UnitsNotReady')
    })
    const removeDocs = jest.fn(async () => {})
    const ctx = pushRealContext(SENT, { setFixedRates, removeDocs }, [], {
      looks: [[ALERT], []]
    })

    const done = spec.scenarios.pushReal(ctx).catch((error: unknown) => error)
    await jest.advanceTimersByTimeAsync(0)
    expect(await done).toEqual(new Error('UnitsNotReady'))
    expect(ctx.checkpoint).toHaveBeenCalledWith(
      'push-real-shade',
      expect.anything()
    )
    expect(removeDocs).toHaveBeenCalled()
  })

  const DOWN_ANDROID = { swipe: { start: '50%, 0%', end: '50%, 70%' } }

  /** Runs pushReal to its end, letting `ms` pass, and answers its steps. */
  async function pushRealSteps(
    ms: number,
    phone: Pick<FakePhone, 'looks'> & Partial<FakePhone>,
    logs: string[] = []
  ): Promise<{ steps: unknown[]; waited: number }> {
    const steps: unknown[] = []
    const ctx = pushRealContext(SENT, CLEAN, logs, { ...phone, steps })
    const started = Date.now()
    let waited = -1
    const done = spec.scenarios.pushReal(ctx).then(() => {
      waited = Date.now() - started
    })
    await jest.advanceTimersByTimeAsync(ms)
    await done
    return { steps, waited }
  }

  it('pushReal opens the shade again at once when no banner shows the alert', async () => {
    const { steps, waited } = await pushRealSteps(0, { looks: [[ALERT], []] })
    expect(waited).toBe(0)
    expect(steps).toEqual([
      // Edge goes to the background before the price moves:
      HOME,
      DOWN_ANDROID,
      'settled',
      { look: [ALERT] },
      HOME,
      // The home screen has no banner:
      { look: [] },
      DOWN_ANDROID,
      'settled',
      { look: [ALERT] },
      'push-real-shade',
      HOME
    ])
  })

  it("pushReal waits for the alert's banner to go, and no longer", async () => {
    const { steps, waited } = await pushRealSteps(13000, {
      platform: 'ios',
      looks: [['Software Update'], [ALERT], [ALERT], [ALERT], ['Edge'], [ALERT]]
    })
    // One look at the shade later, then two at the banner:
    expect(waited).toBe(10000 + 2000)
    expect(steps).toEqual([
      HOME,
      DOWN_IOS,
      'settled',
      { look: ['Software Update'] },
      // An iPhone's Notification Center goes back up before the next look:
      UP_IOS,
      HOME,
      DOWN_IOS,
      'settled',
      { look: [ALERT] },
      UP_IOS,
      HOME,
      { look: [ALERT] },
      { look: [ALERT] },
      { look: ['Edge'] },
      DOWN_IOS,
      'settled',
      { look: [ALERT] },
      'push-real-shade',
      // The cleanup leaves no Cover Sheet down, which would lock the phone:
      UP_IOS,
      HOME
    ])
  })

  it('pushReal goes on looking when the shade opens again without the alert', async () => {
    const logs: string[] = []
    const { steps, waited } = await pushRealSteps(
      10000,
      { looks: [[ALERT], [], ['Software Update'], [ALERT], [], [ALERT]] },
      logs
    )
    expect(waited).toBe(10000)
    expect(steps).toEqual([
      HOME,
      DOWN_ANDROID,
      'settled',
      { look: [ALERT] },
      HOME,
      { look: [] },
      DOWN_ANDROID,
      'settled',
      { look: ['Software Update'] },
      HOME,
      DOWN_ANDROID,
      'settled',
      { look: [ALERT] },
      HOME,
      { look: [] },
      DOWN_ANDROID,
      'settled',
      { look: [ALERT] },
      'push-real-shade',
      HOME
    ])
    expect(logs.join()).not.toContain('in the shade after')
  })

  it.each([
    ['a banner that never goes', [ALERT], [{ look: [ALERT] }]],
    ['an alert that never shows', ['Software Update'], [HOME]]
  ])(
    'pushReal opens the shade for the checkpoint at its deadline, after %s',
    async (_name, texts, last) => {
      const logs: string[] = []
      const { steps, waited } = await pushRealSteps(
        120000,
        { looks: Array.from({ length: 200 }, () => texts) },
        logs
      )
      expect(waited).toBe(120000)
      expect(logs).toContain(
        'no ".*Bitcoin \\(BTC\\) is up.*" in the shade after 120 s'
      )
      expect(steps.slice(-5)).toEqual([
        ...last,
        DOWN_ANDROID,
        'settled',
        'push-real-shade',
        HOME
      ])
    }
  )

  it('pushReal puts the shade away after a checkpoint that fails', async () => {
    const steps: unknown[] = []
    const ctx = pushRealContext(SENT, CLEAN, [], {
      platform: 'ios',
      steps,
      looks: Array.from({ length: 20 }, () => ['Software Update'])
    })
    ctx.checkpoint.mockImplementation(async (id: unknown) => {
      steps.push(id)
      throw new Error('not visible')
    })

    const done = spec.scenarios.pushReal(ctx).catch((error: unknown) => error)
    await jest.advanceTimersByTimeAsync(120000)
    expect(await done).toEqual(new Error('not visible'))
    expect(steps.slice(-3)).toEqual(['push-real-shade', UP_IOS, HOME])
  })
})
