import { describe, expect, it } from '@jest/globals'

import { makeFakeClock } from '../test/fakeClock'
import { fakeServerLog } from '../test/fakeControl'
import { IPHONE_AGENT, LOG_HOSTS, logLine } from '../test/fakeWebLog'
import type { EdgeDevice } from './device'
import {
  type AppSwitch,
  HEARD_MS,
  makeScenarioNetwork,
  type PhoneNetworkMaker,
  PROOF_CUT_MS,
  PROOF_QUIET_MS,
  type ScenarioNetwork
} from './network'
import { BlockedError, HarnessError } from './result'

interface Bench {
  network: ScenarioNetwork
  events: string[]
  /** The web log's lines. */
  log: string[]
  clock: ReturnType<typeof makeFakeClock>
  /** The calls that fail, by name, with what they throw. */
  broken: { shape?: Error; restore?: Error }
  /** The lines that the log has by now, by the clock. */
  lateLog: { read: () => string[] }
}

function bench(platform: 'android' | 'ios' = 'ios'): Bench {
  const events: string[] = []
  const log: string[] = ['before']
  const clock = makeFakeClock()
  const broken: Bench['broken'] = {}
  const lateLog: Bench['lateLog'] = { read: () => [] }
  const maker: PhoneNetworkMaker = {
    shape: async (role, _device, shape) => {
      events.push(`shape ${role} ${JSON.stringify(shape)}`)
      if (broken.shape != null) throw broken.shape
    },
    restore: async role => {
      events.push(`restore ${role}`)
      if (broken.restore != null) throw broken.restore
    },
    reached: role => {
      events.push(`reached ${role}`)
    }
  }
  const network = makeScenarioNetwork({
    role: 'phone',
    // eslint-disable-next-line @typescript-eslint/consistent-type-assertions
    device: {} as EdgeDevice,
    platform,
    maker,
    control: {
      serverLog: fakeServerLog(() => [...log, ...lateLog.read()].join('\n'))
    },
    hosts: LOG_HOSTS,
    now: clock.clock.now,
    sleep: clock.clock.sleep
  })
  return { network, events, log, clock, broken, lateLog }
}

/** An app whose start does this, and whose stop is noted. */
const appOf = (b: Bench, start: () => Promise<void>): AppSwitch => ({
  stop: async () => {
    b.events.push('stop')
  },
  start
})

describe('ctx.network', () => {
  it('cuts, answering the end of the log once the cut holds', async () => {
    const b = bench()
    expect(await b.network.cut()).toBe('before'.length)
    await b.network.restore()
    expect(b.events).toEqual(['shape phone {"lossPct":100}', 'restore phone'])
  })

  it('delays both directions', async () => {
    const b = bench('android')
    await b.network.delay(4000)
    expect(b.events).toEqual(['shape phone {"latencyMs":4000}'])
  })
})

describe('proveReached', () => {
  it('passes when the cut silences the app and its end lets it through', async () => {
    const b = bench()
    let launches = 0
    await b.network.proveReached(
      appOf(b, async () => {
        launches += 1
        // The dead socket's line comes during the cut, and says nothing:
        b.log.push(logLine('change', IPHONE_AGENT, 101))
        if (launches === 2) b.log.push(logLine('info'))
      })
    )
    expect(launches).toBe(2)
    // Stopped before the cut, so no request of it is logged late:
    expect(b.events).toEqual([
      'stop',
      'shape phone {"lossPct":100}',
      'restore phone',
      'stop',
      'reached phone'
    ])
  })

  it('is a harness error when the app is heard during the cut', async () => {
    const b = bench()
    await expect(
      b.network.proveReached(
        appOf(b, async () => {
          b.log.push(logLine('info'))
        })
      )
    ).rejects.toThrow(
      new HarnessError(
        "phone's app sent the stack 1 request(s) while its network was cut: it may be on another network, and must be looked at by hand"
      )
    )
    expect(b.events).toEqual([
      'stop',
      'shape phone {"lossPct":100}',
      'restore phone'
    ])
  })

  it('is a harness error when the app is not heard after it', async () => {
    const b = bench()
    const started = b.clock.clock.now()
    await expect(
      b.network.proveReached(
        appOf(b, async () => {
          // None of these is the app reaching the stack:
          b.log.push(
            logLine('change', IPHONE_AGENT, 101),
            logLine('login', 'node'),
            logLine('sync', 'Mozilla/5.0 (Windows NT 10.0)')
          )
        })
      )
    ).rejects.toThrow(/sent the stack nothing in the 60 s/)
    expect(b.clock.clock.now() - started).toBeGreaterThanOrEqual(HEARD_MS)
    expect(b.events).not.toContain('reached phone')
  })

  it('is a harness error when the app is first heard a while after its start', async () => {
    const b = bench()
    const { now } = b.clock.clock
    let startedAt = Infinity
    b.lateLog.read = () =>
      now() >= startedAt + PROOF_QUIET_MS - 1000 ? [logLine('info')] : []
    await expect(
      b.network.proveReached(
        appOf(b, async () => {
          startedAt = now()
        })
      )
    ).rejects.toThrow(/1 request\(s\) while its network was cut/)
    expect(b.events).not.toContain('reached phone')
  })

  it('restores the network when the start throws, whose error is the one thrown', async () => {
    for (const restore of [undefined, new HarnessError('not restored')]) {
      const b = bench()
      b.broken.restore = restore
      await expect(
        b.network.proveReached(
          appOf(b, async () => {
            throw new Error('no launch')
          })
        )
      ).rejects.toThrow('no launch')
      expect(b.events).toEqual([
        'stop',
        'shape phone {"lossPct":100}',
        'restore phone'
      ])
    }
  })

  it('is a harness error when the network cannot be restored', async () => {
    const b = bench()
    b.broken.restore = new HarnessError('not restored')
    await expect(
      b.network.proveReached(appOf(b, async () => {}))
    ).rejects.toThrow('not restored')
    expect(b.events).not.toContain('reached phone')
  })

  it('is a harness error, not a blocked run, when Mason refuses its cut', async () => {
    const b = bench()
    b.broken.shape = new BlockedError('Mason cannot shape it: 409')
    await expect(
      b.network.proveReached(appOf(b, async () => {}))
    ).rejects.toThrow(
      new HarnessError(
        'Mason cannot shape it: 409: it may be on another network, and must be looked at by hand'
      )
    )
  })

  it('proves nothing by a cut long enough for the phone to leave', async () => {
    const b = bench()
    await expect(
      b.network.proveReached(
        appOf(b, async () => {
          await b.clock.clock.sleep(PROOF_CUT_MS)
        })
      )
    ).rejects.toThrow(/long enough for the phone to leave it/)
    expect(b.events).toEqual([
      'stop',
      'shape phone {"lossPct":100}',
      'restore phone'
    ])
  })

  it('is refused for an Android phone, before anything is cut', async () => {
    const b = bench('android')
    await expect(
      b.network.proveReached(appOf(b, async () => {}))
    ).rejects.toThrow(/only an iPhone leaves its Wi-Fi/)
    expect(b.events).toEqual([])
  })
})
