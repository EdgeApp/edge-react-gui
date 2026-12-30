import { describe, expect, it } from '@jest/globals'

import { makeFakeClock } from '../test/fakeClock'
import { IPHONE_AGENT, LOG_HOSTS, logLine } from '../test/fakeWebLog'
import type { EdgeDevice } from './device'
import {
  HEARD_MS,
  makeScenarioNetwork,
  type PhoneNetworkMaker,
  PROOF_CUT_MS,
  type ScenarioNetwork
} from './network'
import { HarnessError } from './result'

interface Bench {
  network: ScenarioNetwork
  events: string[]
  /** The web log's lines; an offset is a count of them. */
  log: string[]
  clock: ReturnType<typeof makeFakeClock>
}

function bench(platform: 'android' | 'ios' = 'ios'): Bench {
  const events: string[] = []
  const log: string[] = ['before']
  const clock = makeFakeClock()
  const maker: PhoneNetworkMaker = {
    shape: async (role, _device, shape) => {
      events.push(`shape ${role} ${JSON.stringify(shape)}`)
    },
    restore: async role => {
      events.push(`restore ${role}`)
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
      serverLog: async (unit, since = 0) => {
        const from = since === 'end' ? log.length : since
        return {
          unit,
          from,
          to: log.length,
          text: log.slice(from).join('\n')
        }
      }
    },
    hosts: LOG_HOSTS,
    now: clock.clock.now,
    sleep: clock.clock.sleep
  })
  return { network, events, log, clock }
}

describe('ctx.network', () => {
  it('cuts, answering the end of the log once the cut holds', async () => {
    const b = bench()
    expect(await b.network.cut()).toBe(1)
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
    await b.network.proveReached(async () => {
      launches += 1
      // The dead socket's line comes during the cut, and says nothing:
      b.log.push(logLine('change', IPHONE_AGENT, 101))
      if (launches === 2) b.log.push(logLine('info'))
    })
    expect(launches).toBe(2)
    expect(b.events).toEqual([
      'shape phone {"lossPct":100}',
      'restore phone',
      'reached phone'
    ])
  })

  it('is a harness error when the app is heard during the cut', async () => {
    const b = bench()
    await expect(
      b.network.proveReached(async () => {
        b.log.push(logLine('info'))
      })
    ).rejects.toThrow(
      new HarnessError(
        "phone's app sent the stack 1 request(s) while its network was cut: it may be on another network, and must be looked at by hand"
      )
    )
    expect(b.events).toEqual(['shape phone {"lossPct":100}', 'restore phone'])
  })

  it('is a harness error when the app is not heard after it', async () => {
    const b = bench()
    const started = b.clock.clock.now()
    await expect(
      b.network.proveReached(async () => {
        // Neither of these is the app reaching the stack:
        b.log.push(
          logLine('change', IPHONE_AGENT, 101),
          logLine('login', 'node'),
          logLine('sync', 'Mozilla/5.0 (Windows NT 10.0)')
        )
      })
    ).rejects.toThrow(/sent the stack nothing in the 60 s/)
    expect(b.clock.clock.now() - started).toBeGreaterThanOrEqual(HEARD_MS)
    expect(b.events).not.toContain('reached phone')
  })

  it('restores the network when the relaunch throws', async () => {
    const b = bench()
    await expect(
      b.network.proveReached(async () => {
        throw new Error('no launch')
      })
    ).rejects.toThrow('no launch')
    expect(b.events).toEqual(['shape phone {"lossPct":100}', 'restore phone'])
  })

  it('proves nothing by a cut long enough for the phone to leave', async () => {
    const b = bench()
    await expect(
      b.network.proveReached(async () => {
        await b.clock.clock.sleep(PROOF_CUT_MS)
      })
    ).rejects.toThrow(/long enough for the phone to leave it/)
    expect(b.events).toEqual(['shape phone {"lossPct":100}', 'restore phone'])
  })

  it('is refused for an Android phone, before anything is cut', async () => {
    const b = bench('android')
    await expect(b.network.proveReached(async () => {})).rejects.toThrow(
      /only an iPhone leaves its Wi-Fi/
    )
    expect(b.events).toEqual([])
  })
})
