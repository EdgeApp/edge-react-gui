import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import type { EdgeDevice } from '../core/device'
import { BlockedError, HarnessError } from '../core/result'
import { commandFailure } from '../test/fakeDevice'
import type { DevicesClient } from './devices'
import { Blocked } from './errors'
import { makePhoneNetwork, type PhoneNetwork, RESTORE_MS } from './network'
import { TAKE_OVER_MS } from './photos'

const CUT = { lossPct: 100 }

/** A command that ran and failed, as Mason answers it. */
const refused = commandFailure

/** What Mason answers for a phone whose host has no conditioner. */
const NO_SHAPER = Object.assign(
  new Error('no traffic shaper is configured for phone-id on this host'),
  { name: 'MasonError', code: 'UNSUPPORTED' }
)

interface Bench {
  network: PhoneNetwork
  device: EdgeDevice
  events: string[]
  lines: string[]
  /** The calls that fail, by name, with what they throw. */
  broken: Record<string, unknown>
  client: DevicesClient
  /** When the scenario's calls in flight have ended. */
  idle: { current: Promise<void> }
}

function bench(
  phones: Record<string, 'android' | 'ios'> = { phone: 'ios' },
  timers?: Parameters<typeof makePhoneNetwork>[0]['timers']
): Bench {
  const events: string[] = []
  const lines: string[] = []
  const broken: Record<string, unknown> = {}
  const idle = { current: Promise.resolve() }
  const did = async (event: string, name: string): Promise<void> => {
    events.push(event)
    if (name in broken) throw broken[name]
  }
  const deviceOf = (id: string): EdgeDevice =>
    ({
      setTrafficShape: async (shape: object) => {
        await did(`${id} set ${JSON.stringify(shape)}`, 'set')
      },
      resetTrafficShape: async () => {
        await did(`${id} reset`, 'reset')
      }
    } as unknown as EdgeDevice)
  const client = {
    attach: async (id: string) => {
      await did(`${id} attach`, 'attach')
      return deviceOf(id)
    },
    attachDevice: async ({ device: id }: { device: string }) => {
      await did(`${id} attach again`, 'attachDevice')
      return { id }
    },
    attachOptionsOf: () => ({}),
    edgeDevice: ({ id }: { id: string }) => deviceOf(id),
    detach: async (id: string) => {
      await did(`${id} detach`, 'detach')
    }
  } as unknown as DevicesClient
  const network = makePhoneNetwork({
    phones: Object.fromEntries(
      Object.entries(phones).map(([role, platform]) => [
        role,
        { id: `${role}-id`, platform, appId: 'app.test' }
      ])
    ),
    noCaptures: false,
    takeOver: () => {
      events.push('take over')
      return { client, idle: idle.current }
    },
    say: line => lines.push(line),
    timers
  })
  return {
    network,
    device: deviceOf('own'),
    events,
    lines,
    broken,
    client,
    idle
  }
}

describe('prove', () => {
  it('shapes each phone by 1 ms and clears it', async () => {
    const b = bench({ phone: 'ios', other: 'android' })
    await b.network.prove(b.client, 'phone')
    await b.network.prove(b.client, 'other')
    assert.deepEqual(b.events, [
      'phone-id attach',
      'phone-id set {"latencyMs":1}',
      'phone-id reset',
      'other-id attach',
      'other-id set {"latencyMs":1}',
      'other-id reset'
    ])
    assert.equal(b.network.fault(), undefined)
  })

  it("blocks with Mason's reason when a phone cannot be shaped", async () => {
    const b = bench()
    b.broken.set = refused('409: not on a shaped network')
    await assert.rejects(
      b.network.prove(b.client, 'phone'),
      (error: unknown) => {
        assert.ok(error instanceof Blocked)
        assert.match(error.message, /phone, phone-id: 409: not on a shaped/)
        return true
      }
    )
    // It was never shaped, so nothing makes the blocked run a harness error:
    assert.equal(b.network.fault(), undefined)
  })

  it('blocks on a phone whose host has no conditioner', async () => {
    const b = bench()
    b.broken.set = NO_SHAPER
    await assert.rejects(b.network.prove(b.client, 'phone'), (error: Error) => {
      assert.ok(error instanceof Blocked)
      assert.match(error.message, /cannot shape .*no traffic shaper/)
      return true
    })
  })

  it('leaves a shape whose reset is refused to the end, which clears it', async () => {
    const b = bench()
    b.broken.reset = refused('502')
    await assert.rejects(b.network.prove(b.client, 'phone'), (error: Error) => {
      assert.ok(error instanceof Blocked)
      assert.match(error.message, /cannot restore the network of phone/)
      return true
    })
    assert.equal(b.network.fault(), 'the network of phone may still be shaped')
    delete b.broken.reset
    await b.network.end()
    assert.equal(b.events.at(-1), 'phone-id reset')
    assert.equal(b.network.fault(), undefined)
  })

  it('passes on an error that is no refusal', async () => {
    const b = bench()
    const lost = new Error('connection lost')
    b.broken.set = lost
    await assert.rejects(b.network.prove(b.client, 'phone'), lost)
  })
})

describe("a scenario's calls", () => {
  it('never make a refusal the app’s failure', async () => {
    const b = bench()
    b.broken.set = refused('502')
    await assert.rejects(b.network.shape('phone', b.device, CUT), BlockedError)
    // Mason did neither, so the phone was not cut, and has nothing to clear:
    assert.equal(b.network.unchecked(), undefined)
    assert.equal(b.network.fault(), undefined)
    b.broken.set = NO_SHAPER
    await assert.rejects(b.network.shape('phone', b.device, CUT), BlockedError)
    b.broken.reset = refused('502')
    await assert.rejects(b.network.restore('phone', b.device), HarnessError)
  })

  it('keep an earlier cut in mind when a later shape is refused', async () => {
    const b = bench()
    await b.network.shape('phone', b.device, CUT)
    b.broken.set = refused('502')
    await assert.rejects(b.network.shape('phone', b.device, CUT), BlockedError)
    assert.match(b.network.unchecked() ?? '', /phone was cut/)
    assert.match(b.network.fault() ?? '', /phone may still be shaped/)
  })

  it('pass on an error that is no refusal', async () => {
    const b = bench()
    const lost = new Error('connection lost')
    Object.assign(b.broken, { set: lost, reset: lost })
    await assert.rejects(b.network.shape('phone', b.device, CUT), lost)
    await assert.rejects(b.network.restore('phone', b.device), lost)
  })

  it('refuse a role the runner does not know, and one after the end', async () => {
    const b = bench()
    await assert.rejects(b.network.restore('nobody', b.device), /no role/)
    await b.network.end()
    await assert.rejects(
      b.network.shape('phone', b.device, CUT),
      /the scenario has ended/
    )
  })
})

describe('end', () => {
  it('sends nothing when nothing is left', async () => {
    const b = bench()
    await b.network.shape('phone', b.device, CUT)
    await b.network.restore('phone', b.device)
    b.events.length = 0
    await b.network.end()
    assert.deepEqual(b.events, [])
    assert.equal(b.network.isEnding(), false)
    assert.equal(b.network.fault(), undefined)
  })

  it('clears what is left, once, and only on that phone', async () => {
    const b = bench({ phone: 'ios', other: 'android' })
    await b.network.shape('other', b.device, { latencyMs: 4000 })
    b.events.length = 0
    const ends = [b.network.end(), b.network.end()]
    assert.equal(b.network.isEnding(), true)
    await Promise.all(ends)
    assert.deepEqual(b.events, [
      'take over',
      'other-id attach again',
      'other-id reset'
    ])
    assert.equal(b.network.fault(), undefined)
    assert.equal(b.network.unchecked(), undefined)
  })

  it('clears a shape whose answer was lost', async () => {
    const b = bench()
    b.broken.set = new Error('connection lost')
    await assert.rejects(b.network.shape('phone', b.device, CUT))
    await b.network.end()
    assert.ok(b.events.includes('phone-id reset'))
  })

  it('waits for the calls in flight, whose shape would land after the reset', async () => {
    const b = bench()
    await b.network.shape('phone', b.device, CUT)
    b.events.length = 0
    let land = (): void => {}
    b.idle.current = new Promise(resolve => {
      land = resolve
    })
    const ended = b.network.end()
    await new Promise(resolve => setImmediate(resolve))
    assert.deepEqual(b.events, ['take over'])
    land()
    await ended
    assert.deepEqual(b.events.slice(1), [
      'phone-id attach again',
      'phone-id reset'
    ])
  })

  it('ends the session when the phone does not clear, and resets it on a new one', async () => {
    const b = bench()
    await b.network.shape('phone', b.device, CUT)
    b.events.length = 0
    b.broken.reset = refused('502')
    const { detach } = b.client
    b.client.detach = async id => {
      await detach(id)
      delete b.broken.reset
    }
    await b.network.end()
    assert.deepEqual(b.events, [
      'take over',
      'phone-id attach again',
      'phone-id reset',
      'phone-id detach',
      'phone-id attach again',
      'phone-id reset'
    ])
    assert.equal(b.network.fault(), undefined)
  })

  it('takes no answered detach for a reset', async () => {
    const b = bench()
    await b.network.shape('phone', b.device, CUT)
    b.broken.reset = refused('502')
    await b.network.end()
    assert.ok(b.events.includes('phone-id detach'))
    assert.equal(b.network.fault(), 'the network of phone may still be shaped')
    assert.ok(!b.lines.join('\n').includes('is cleared'))
  })

  it('resets on a new session when there was none to end', async () => {
    const b = bench()
    await b.network.shape('phone', b.device, CUT)
    b.broken.detach = refused('gone')
    const { attachDevice } = b.client
    let attaches = 0
    b.client.attachDevice = async opts => {
      if (++attaches === 1) throw refused('no session')
      return await attachDevice(opts)
    }
    await b.network.end()
    assert.equal(b.network.fault(), undefined)
    assert.match(b.lines.join('\n'), /clearing phone-id: no session/)
    assert.match(b.lines.join('\n'), /detaching phone-id: gone/)
  })

  /** Timers that run out at once, for the waits this says. */
  const timersOf = (
    isOver: (ms: number) => boolean,
    waits: number[] = []
  ): Parameters<typeof makePhoneNetwork>[0]['timers'] => ({
    setTimeout: (fn, ms) => {
      waits.push(ms)
      if (isOver(ms)) setImmediate(fn)
      return 0
    },
    clearTimeout: () => undefined
  })

  it('gives the calls in flight and each try their own time', async () => {
    const waits: number[] = []
    const b = bench(
      undefined,
      timersOf(() => true, waits)
    )
    await b.network.shape('phone', b.device, CUT)
    b.idle.current = new Promise(() => {})
    b.client.attachDevice = async () => await new Promise(() => {})
    b.client.detach = async () => {
      await new Promise(() => {})
    }
    await b.network.end()
    assert.deepEqual(waits, [TAKE_OVER_MS, RESTORE_MS, RESTORE_MS])
    assert.match(b.network.fault() ?? '', /may still be shaped/)
  })

  it('sends nothing more for a try that is late', async () => {
    const b = bench(
      undefined,
      timersOf(ms => ms === RESTORE_MS)
    )
    await b.network.shape('phone', b.device, CUT)
    b.events.length = 0
    const { attachDevice } = b.client
    const attached: Array<() => void> = []
    b.client.attachDevice = async opts => {
      await new Promise<void>(resolve => {
        attached.push(resolve)
      })
      return await attachDevice(opts)
    }
    await b.network.end()
    assert.equal(attached.length, 2)
    for (const answer of attached) answer()
    await new Promise(resolve => setImmediate(resolve))
    // Both attaches answered at last, and neither was followed by a reset:
    assert.deepEqual(b.events, [
      'take over',
      'phone-id detach',
      'phone-id attach again',
      'phone-id attach again'
    ])
    assert.match(b.network.fault() ?? '', /may still be shaped/)
  })
})

describe('unchecked', () => {
  it('names an iPhone that was cut, until it is known to be reached', async () => {
    const b = bench()
    await b.network.shape('phone', b.device, { latencyMs: 4000 })
    assert.equal(b.network.unchecked(), undefined)
    await b.network.shape('phone', b.device, CUT)
    await b.network.restore('phone', b.device)
    assert.match(
      b.network.unchecked() ?? '',
      /^the network of phone was cut, and where the phone is was not checked/
    )
    b.network.reached('phone')
    assert.equal(b.network.unchecked(), undefined)
  })

  it('does not name an Android phone', async () => {
    const b = bench({ phone: 'android' })
    await b.network.shape('phone', b.device, CUT)
    assert.equal(b.network.unchecked(), undefined)
  })
})
