import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { withoutCredentials } from '../../core/worlds'
import { makeFakeControl } from '../test/fakeControl'
import { privateTexts, secretFiles } from '../test/fakeSecretWorld'
import {
  type ControlClient,
  controlClient,
  type Health,
  notAnswering,
  restoreWorlds,
  waitHealthy
} from './restore'

interface Seen {
  url: string
  method: string
  headers: Record<string, string>
  body?: any
}

function fakeFetch(answer: (seen: Seen) => [number, string]): {
  fetchFn: typeof fetch
  seen: Seen[]
} {
  const seen: Seen[] = []
  const fetchFn: typeof fetch = async (input, init = {}) => {
    const request: Seen = {
      url: input instanceof Request ? input.url : input.toString(),
      method: init.method ?? 'GET',
      headers: (init.headers ?? {}) as Record<string, string>,
      body: init.body == null ? undefined : JSON.parse(init.body as string)
    }
    seen.push(request)
    const [status, text] = answer(request)
    return new Response(text, { status })
  }
  return { fetchFn, seen }
}

const TARGET = {
  url: 'https://control.p01.example.com/',
  token: 'test-control-token-0001'
}
const healthy: Health = {
  active: true,
  units: { login: { unit: 'edge-e2e-login', state: 'active', commit: 'abc' } }
}

describe('controlClient', () => {
  it('reads /health with the bearer token', async () => {
    const { fetchFn, seen } = fakeFetch(() => [200, JSON.stringify(healthy)])
    assert.deepEqual(await controlClient(TARGET, fetchFn).health(), healthy)
    assert.equal(seen[0].url, 'https://control.p01.example.com/health')
    assert.equal(seen[0].method, 'GET')
    assert.equal(
      seen[0].headers.authorization,
      'Bearer test-control-token-0001'
    )
    assert.equal(seen[0].headers['content-type'], undefined)
    assert.equal(seen[0].body, undefined)
  })

  it('registers a key', async () => {
    const { fetchFn, seen } = fakeFetch(() => [200, '{"ok":true}'])
    const key = {
      apiKey: 'test-api-key',
      apiSecret: 'abcd',
      appId: 'app',
      flags: { x: 1 }
    }
    assert.deepEqual(await controlClient(TARGET, fetchFn).registerKey(key), {
      ok: true
    })
    assert.equal(seen[0].url, 'https://control.p01.example.com/login/api-keys')
    assert.equal(seen[0].method, 'POST')
    assert.equal(seen[0].headers['content-type'], 'application/json')
    assert.equal(
      seen[0].headers.authorization,
      'Bearer test-control-token-0001'
    )
    assert.deepEqual(seen[0].body, key)
  })

  it('restores a world', async () => {
    const { fetchFn, seen } = fakeFetch(() => [200, ''])
    assert.deepEqual(
      await controlClient(TARGET, fetchFn).restoreWorld('funded'),
      {}
    )
    assert.equal(seen[0].url, 'https://control.p01.example.com/world/restore')
    assert.equal(seen[0].method, 'POST')
    assert.deepEqual(seen[0].body, { world: 'funded' })
  })

  it('restores a world from the files it is given', async () => {
    const { fetchFn, seen } = fakeFetch(() => [200, ''])
    const files = { accounts: { world: 'secret-x', accounts: [] }, couch: {} }
    await controlClient(TARGET, fetchFn).restoreWorld('secret-x', files)
    assert.deepEqual(seen[0].body, { world: 'secret-x', files })
  })

  it('captures what accounts own', async () => {
    const couch = { sync_store: [{ _id: 'r:1', _rev: '1-a' }] }
    const { fetchFn, seen } = fakeFetch(() => [200, JSON.stringify({ couch })])
    const accounts = [{ loginId: 'a', loginIds: ['a'], repos: ['r'] }]
    assert.deepEqual(
      await controlClient(TARGET, fetchFn).captureWorld(accounts),
      { couch }
    )
    assert.equal(seen[0].url, 'https://control.p01.example.com/world/capture')
    assert.equal(seen[0].method, 'POST')
    assert.deepEqual(seen[0].body, { accounts })
  })

  it("sets a login's IP validation", async () => {
    const { fetchFn, seen } = fakeFetch(() => [200, '{"removed":2}'])
    const client = controlClient(TARGET, fetchFn)
    assert.deepEqual(await client.ipValidation('bG9naW4=', 'enforce'), {
      removed: 2
    })
    assert.equal(
      seen[0].url,
      'https://control.p01.example.com/login/ipValidation'
    )
    assert.equal(seen[0].method, 'POST')
    assert.deepEqual(seen[0].body, { loginId: 'bG9naW4=', mode: 'enforce' })
  })

  it('throws on a non-2xx, naming the method, path and status', async () => {
    const { fetchFn } = fakeFetch(() => [401, 'no token'])
    await assert.rejects(controlClient(TARGET, fetchFn).restoreWorld('x'), {
      message:
        'the control server answered POST /world/restore with 401: no token'
    })
    const { fetchFn: broken } = fakeFetch(() => [503, 'x'.repeat(300)])
    await assert.rejects(controlClient(TARGET, broken).health(), {
      message: `the control server answered GET /health with 503: ${'x'.repeat(
        200
      )}`
    })
  })
})

function scripted(
  replies: Array<Health | Error>
): ControlClient & { calls: number } {
  const client: ControlClient & { calls: number } = {
    calls: 0,
    ...makeFakeControl({
      health: async () => {
        const reply = replies[Math.min(client.calls++, replies.length - 1)]
        if (reply instanceof Error) throw reply
        return reply
      }
    })
  }
  return client
}

describe('waitHealthy', () => {
  it('answers once every unit is active', async () => {
    let pauses = 0
    const client = scripted([healthy])
    assert.deepEqual(
      await waitHealthy(client, {
        tries: 3,
        pause: async () => {
          ++pauses
        }
      }),
      healthy
    )
    assert.equal(pauses, 0)
  })

  it('retries on errors and inactive units', async () => {
    let pauses = 0
    const client = scripted([
      new Error('connection refused'),
      { active: false, units: {} },
      {
        active: true,
        units: { login: { unit: 'edge-e2e-login', state: 'activating' } }
      },
      healthy
    ])
    assert.deepEqual(
      await waitHealthy(client, {
        tries: 5,
        pause: async () => {
          ++pauses
        }
      }),
      healthy
    )
    assert.equal(client.calls, 4)
    assert.equal(pauses, 3)
  })

  it('throws after tries with the last reply', async () => {
    const inactive = {
      active: true,
      units: { sync: { unit: 'edge-e2e-sync', state: 'failed' } }
    }
    const client = scripted([inactive])
    await assert.rejects(
      waitHealthy(client, { tries: 3, pause: async () => {} }),
      {
        message: `the stack never became healthy: ${JSON.stringify(inactive)}`
      }
    )
    assert.equal(client.calls, 3)
    await assert.rejects(
      waitHealthy(scripted([new Error('refused')]), {
        tries: 2,
        pause: async () => {}
      }),
      {
        message: 'the stack never became healthy: refused'
      }
    )
  })

  it('accepts a reply with no units', async () => {
    const reply = { active: true } as unknown as Health
    assert.deepEqual(
      await waitHealthy(scripted([reply]), { tries: 1, pause: async () => {} }),
      reply
    )
  })
})

describe('servers answering through Caddy', () => {
  const statuses = (sequence: Array<number | Error>): typeof fetch => {
    let i = 0
    return (async () => {
      const next = sequence[Math.min(i++, sequence.length - 1)]
      if (next instanceof Error) throw next
      return new Response('', { status: next })
    }) as unknown as typeof fetch
  }

  it('names the first host Caddy cannot reach yet', async () => {
    const hosts = [
      'https://login.p01.example.com',
      'https://info.p01.example.com'
    ]
    assert.equal(await notAnswering(hosts, statuses([404, 200])), undefined)
    assert.equal(
      await notAnswering(hosts, statuses([200, 502])),
      'https://info.p01.example.com answers 502'
    )
    assert.equal(
      await notAnswering(hosts, statuses([new Error('refused')])),
      'https://login.p01.example.com: refused'
    )
    assert.equal(await notAnswering([]), undefined)
  })

  it('keeps waiting while systemd says active but a server still answers 502', async () => {
    // Found on a real stack: after a key delete, login restarted behind an "active" /health.
    let pauses = 0
    const health = await waitHealthy(scripted([healthy, healthy, healthy]), {
      tries: 5,
      pause: async () => {
        ++pauses
      },
      hosts: ['https://login.p01.example.com'],
      fetchFn: statuses([502, 503, 200])
    })
    assert.deepEqual(health, healthy)
    assert.equal(pauses, 2)
  })

  it('gives up naming the silent host', async () => {
    await assert.rejects(
      waitHealthy(scripted([healthy]), {
        tries: 2,
        pause: async () => undefined,
        hosts: ['https://sync.p01.example.com'],
        fetchFn: statuses([504])
      }),
      /never became healthy: https:\/\/sync\.p01\.example\.com answers 504$/
    )
  })
})

describe('restoreWorlds', () => {
  it('restores each world in order', async () => {
    const order: string[] = []
    const lines: string[] = []
    const client = {
      ...scripted([healthy]),
      restoreWorld: async (world: string) => order.push(world)
    }
    await restoreWorlds(client, ['empty', 'funded', 'swaps'], line =>
      lines.push(line)
    )
    assert.deepEqual(order, ['empty', 'funded', 'swaps'])
    assert.deepEqual(lines, [
      'Restored the world empty.',
      'Restored the world funded.',
      'Restored the world swaps.'
    ])
  })

  it('sends a secret world inline, without its credentials', async () => {
    const files = secretFiles('secret-x')
    const sent: unknown[][] = []
    const client = {
      ...scripted([healthy]),
      restoreWorld: async (...args: unknown[]) => sent.push(args)
    }
    await restoreWorlds(client, ['hello', 'secret-x'], () => {}, {
      'secret-x': files
    })
    assert.deepEqual(sent, [
      ['hello', undefined],
      ['secret-x', withoutCredentials(files)]
    ])
    for (const secret of privateTexts(files))
      assert.ok(!JSON.stringify(sent).includes(secret), secret)
  })

  it('stops at the first failure', async () => {
    const order: string[] = []
    const client = {
      ...scripted([healthy]),
      restoreWorld: async (world: string) => {
        order.push(world)
        if (world === 'bad') throw new Error('no such world')
      }
    }
    await assert.rejects(
      restoreWorlds(client, ['a', 'bad', 'c'], () => {}),
      { message: 'no such world' }
    )
    assert.deepEqual(order, ['a', 'bad'])
  })
})
