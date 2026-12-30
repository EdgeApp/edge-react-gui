import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import type { EdgeDevice } from '../core/device'
import { BlockedError, HarnessError } from '../core/result'
import { commandFailure } from '../test/fakeDevice'
import type { DevicesClient } from './devices'
import { Blocked } from './errors'
import { makePhoneNetwork, type PhoneNetwork, RESTORE_MS } from './network'

const CUT = { lossPct: 100 }

/** A command that ran and failed, as Mason answers it. */
const refused = commandFailure

interface Bench {
  network: PhoneNetwork
  device: EdgeDevice
  events: string[]
  lines: string[]
  /** The calls that fail, by name, with what they throw. */
  broken: Record<string, unknown>
  client: DevicesClient
}

function bench(
  phones: Record<string, 'android' | 'ios'> = { phone: 'ios' },
  timers?: Parameters<typeof makePhoneNetwork>[0]['timers']
): Bench {
  const events: string[] = []
  const lines: string[] = []
  const broken: Record<string, unknown> = {}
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
      return { client, idle: Promise.resolve() }
    },
    say: line => lines.push(line),
    timers
  })
  return { network, device: deviceOf('own'), events, lines, broken, client }
}

describe('prove', () => {
  it('shapes each phone by 1 ms and clears it', async () => {
    const b = bench({ phone: 'ios', other: 'android' })
    await b.network.prove(b.client)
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
    await assert.rejects(b.network.prove(b.client), (error: unknown) => {
      assert.ok(error instanceof Blocked)
      assert.match(error.message, /phone, phone-id: 409: not on a shaped/)
      return true
    })
  })

  it('passes on an error that is no refusal', async () => {
    const b = bench()
    const lost = new Error('connection lost')
    b.broken.set = lost
    await assert.rejects(b.network.prove(b.client), lost)
  })
})

describe("a scenario's calls", () => {
  it('never make a refusal the app’s failure', async () => {
    const b = bench()
    b.broken.set = refused('502')
    await assert.rejects(b.network.shape('phone', b.device, CUT), BlockedError)
    b.broken.reset = refused('502')
    await assert.rejects(b.network.restore('phone', b.device), HarnessError)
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

  it('ends the session when the phone does not clear', async () => {
    const b = bench()
    await b.network.shape('phone', b.device, CUT)
    b.broken.reset = refused('502')
    await b.network.end()
    assert.ok(b.events.includes('phone-id detach'))
    assert.equal(b.network.fault(), undefined)
  })

  it('names the role of a phone neither try clears', async () => {
    const b = bench()
    await b.network.shape('phone', b.device, CUT)
    Object.assign(b.broken, { reset: refused('502'), detach: refused('gone') })
    await b.network.end()
    assert.equal(b.network.fault(), 'the network of phone may still be shaped')
    assert.match(b.lines.join('\n'), /clearing phone-id: 502/)
    assert.match(b.lines.join('\n'), /detaching phone-id: gone/)
  })

  it('gives each try its own time', async () => {
    const waits: number[] = []
    const b = bench(undefined, {
      setTimeout: (fn, ms) => {
        waits.push(ms)
        setImmediate(fn)
        return 0
      },
      clearTimeout: () => undefined
    })
    await b.network.shape('phone', b.device, CUT)
    b.client.attachDevice = async () => await new Promise(() => {})
    b.client.detach = async () => {
      await new Promise(() => {})
    }
    await b.network.end()
    assert.deepEqual(waits, [RESTORE_MS, RESTORE_MS])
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
