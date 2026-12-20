import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describe, it } from 'node:test'

import { defaultConfig } from './config'
import {
  isEvmAddress,
  type NonceClient,
  nonceClient,
  SPEND_READERS,
  spendReaderOf
} from './spendReaders'

const ADDRESS = '0x00000000000000000000000000000000000000a1'
const ONE = 'https://one.example.com'
const TWO = 'https://two.example.com/rpc'
const NOW = 1_800_000_000_000

type Answer = unknown | (() => Response | Promise<Response>)

interface FakeRpc {
  fetchFn: typeof fetch
  /** Each request, `<host> <method>`. */
  asked: string[]
  bodies: string[]
  urls: string[]
}

const hex = (value: number): string => `0x${value.toString(16)}`

/** Public servers: each URL's results by method, or how it answers instead. */
function fakeRpc(servers: Record<string, Record<string, Answer>>): FakeRpc {
  const rpc: FakeRpc = {
    asked: [],
    bodies: [],
    urls: [],
    fetchFn: (async (input: string, init: RequestInit) => {
      const body = init.body as string
      const { method } = JSON.parse(body)
      rpc.asked.push(`${new URL(input).host} ${String(method)}`)
      rpc.bodies.push(body)
      rpc.urls.push(input)
      assert.equal(init.redirect, 'manual')
      const answer = {
        eth_chainId: hex(1),
        eth_getBlockByNumber: { timestamp: hex(NOW / 1000 - 5) },
        eth_getTransactionCount: hex(7),
        ...servers[input]
      }[method as string]
      if (typeof answer === 'function') {
        return await Promise.race([
          (answer as () => Response)(),
          new Promise<never>((resolve, reject) => {
            init.signal?.addEventListener('abort', () => {
              reject(new Error('aborted'))
            })
          })
        ])
      }
      return new Response(JSON.stringify({ result: answer }))
    }) as typeof fetch
  }
  return rpc
}

const clientOf = (
  rpc: FakeRpc,
  provenChains = new Set<string>()
): NonceClient =>
  nonceClient({
    servers: { ethereum: [ONE, TWO] },
    fetchFn: rpc.fetchFn,
    now: () => NOW,
    answerMs: 20,
    provenChains
  })

/** Each way a server fails, and how it is reported. */
const FAILURES: Array<[string, Record<string, Answer>, RegExp]> = [
  [
    'a time-out',
    { eth_chainId: async () => await new Promise(() => {}) },
    /no answer in 0\.02 s/
  ],
  [
    'a dropped connection',
    {
      eth_chainId: () => {
        throw new TypeError(`fetch failed for ${ADDRESS}`)
      }
    },
    /no connection[;)]/
  ],
  [
    'a name that is not found',
    {
      eth_chainId: () => {
        const cause = { code: 'ENOTFOUND', message: ADDRESS }
        throw Object.assign(new TypeError('fetch failed'), { cause })
      }
    },
    /no connection \(ENOTFOUND\)/
  ],
  [
    'a failure whose code is no code',
    {
      eth_chainId: () => {
        const cause = { code: `bad address ${ADDRESS}` }
        throw Object.assign(new TypeError('fetch failed'), { cause })
      }
    },
    /no connection[;)]/
  ],
  [
    'a redirect',
    {
      eth_chainId: () =>
        new Response(null, { status: 302, headers: { location: TWO } })
    },
    /HTTP 302/
  ],
  [
    'an HTTP error',
    { eth_getTransactionCount: () => new Response(ADDRESS, { status: 503 }) },
    /HTTP 503/
  ],
  [
    'a JSON-RPC error',
    {
      eth_getTransactionCount: () =>
        new Response(
          JSON.stringify({
            error: { code: -32000, message: `bad address ${ADDRESS}` }
          })
        )
    },
    /JSON-RPC error -32000/
  ],
  [
    'text that is not JSON',
    { eth_getTransactionCount: () => new Response(`<b>${ADDRESS}</b>`) },
    /an answer that is not JSON/
  ],
  [
    'a malformed count',
    { eth_getTransactionCount: 7 },
    /a malformed eth_getTransactionCount result/
  ],
  [
    'a malformed block',
    { eth_getBlockByNumber: null },
    /a malformed eth_getBlockByNumber result/
  ],
  ['another chain', { eth_chainId: hex(5) }, /chain id 5, not 1/],
  [
    'an old block',
    { eth_getBlockByNumber: { timestamp: hex(NOW / 1000 - 61) } },
    /a newest block 61 s old/
  ],
  [
    'a count below the captured one',
    { eth_getTransactionCount: hex(2) },
    /a count below the captured one/
  ]
]

describe('nonceClient', () => {
  it('asks the first server alone, with the address in the body', async () => {
    const rpc = fakeRpc({})
    assert.equal(await clientOf(rpc).nonce('ethereum', ADDRESS), 7)
    assert.deepEqual(rpc.asked, [
      'one.example.com eth_chainId',
      'one.example.com eth_getBlockByNumber',
      'one.example.com eth_getTransactionCount'
    ])
    assert.ok(rpc.bodies[2].includes(ADDRESS))
    assert.ok(rpc.urls.every(url => !url.includes(ADDRESS)))
  })

  for (const [what, answers, kind] of FAILURES) {
    it(`asks the second server after ${what}`, async () => {
      const rpc = fakeRpc({ [ONE]: answers })
      assert.equal(await clientOf(rpc).nonce('ethereum', ADDRESS, 3), 7)
      assert.ok(rpc.asked.includes('two.example.com eth_getTransactionCount'))
    })

    it(`says which hosts failed, and how, after ${what} from both`, async () => {
      const rpc = fakeRpc({ [ONE]: answers, [TWO]: answers })
      await assert.rejects(
        clientOf(rpc).nonce('ethereum', ADDRESS, 3),
        (error: Error) => {
          assert.equal(error.name, 'NonceUnread')
          assert.match(
            error.message,
            /one\.example\.com: .*; two\.example\.com: /
          )
          assert.match(error.message, kind)
          assert.ok(!error.message.includes(ADDRESS))
          assert.doesNotMatch(error.message, /bad address|<b>|fetch failed/)
          return true
        }
      )
    })
  }

  it('asks for a chain id once in a process, and a failed server once in a check', async () => {
    const rpc = fakeRpc({ [ONE]: { eth_getTransactionCount: 'broken' } })
    const proven = new Set<string>()
    const first = clientOf(rpc, proven)
    for (let i = 0; i < 4; ++i) await first.nonce('ethereum', ADDRESS)
    const count = (line: string): number =>
      rpc.asked.filter(asked => asked === line).length
    // Two requests a server and one a wallet, and no more to the failed one:
    assert.equal(count('one.example.com eth_getTransactionCount'), 1)
    assert.equal(count('two.example.com eth_getTransactionCount'), 4)
    assert.equal(rpc.asked.length, 3 + 2 + 4)

    // Another check looks at the newest block again, and tries each server:
    await clientOf(rpc, proven).nonce('ethereum', ADDRESS)
    assert.equal(count('one.example.com eth_chainId'), 1)
    assert.equal(count('two.example.com eth_chainId'), 1)
    assert.equal(count('one.example.com eth_getBlockByNumber'), 2)
    assert.equal(count('one.example.com eth_getTransactionCount'), 2)
  })

  it('refuses a chain that no server reads', async () => {
    const rpc = fakeRpc({})
    for (const pluginId of ['bitcoin', 'base', 'polygon'])
      await assert.rejects(clientOf(rpc).nonce(pluginId, ADDRESS), {
        name: 'HarnessFault'
      })
    assert.deepEqual(rpc.asked, [])
  })
})

describe('SPEND_READERS', () => {
  it("gives every EVM chain two servers, and its plugin's own chain id", () => {
    const { evmRpcServers } = defaultConfig({ HOME: '/home' })
    const evm = Object.entries(SPEND_READERS).flatMap(([pluginId, reader]) =>
      reader.reader === 'evm-nonce' ? [{ pluginId, ...reader }] : []
    )
    assert.deepEqual(
      evm.map(({ pluginId }) => pluginId).sort(),
      Object.keys(evmRpcServers).sort()
    )
    for (const { pluginId, chainId } of evm) {
      assert.equal(evmRpcServers[pluginId].length, 2)
      // The plugin keeps it to itself, so its file is read as text:
      const info = readFileSync(
        require.resolve(
          `edge-currency-accountbased/lib/ethereum/info/${pluginId}Info.js`
        ),
        'utf8'
      )
      const ids = [...info.matchAll(/chainParams: \{\s*chainId: (\d+)/g)]
      assert.deepEqual(
        ids.map(match => Number(match[1])),
        [chainId],
        pluginId
      )
    }
  })

  it('reads no chain it does not list', () => {
    assert.deepEqual(spendReaderOf('wallet:bitcoin'), { reader: 'cli-history' })
    assert.equal(spendReaderOf('wallet:solana'), undefined)
    assert.equal(spendReaderOf('wallet:toString'), undefined)
    assert.equal(isEvmAddress(ADDRESS), true)
    assert.equal(isEvmAddress('0x1234'), false)
    assert.equal(isEvmAddress(undefined), false)
  })
})
