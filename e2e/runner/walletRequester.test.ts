import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, it } from 'node:test'

import type { EdgeContext } from 'edge-core-js'
import { base16, base64 } from 'rfc4648'

import type { WalletRequesterOptions } from '../core/context'
import { CheckpointFailure, HarnessError } from '../core/result'
import type { OpenContext, OpenContextOptions } from '../core/worlds'
import { loadSpec } from './load'
import { forgetAll, hide } from './redact'
import { runTest } from './run'
import { fakeMason } from './test/fakeMason'
import { fixtureCheckout, runDeps, STACK } from './test/fakeRun'
import { makeWalletRequesters, type WalletRequesters } from './walletRequester'

const VAULT = 'secrets-vault'
const SYNC_KEY = base64.stringify(new Uint8Array(20).fill(0xab))
const DATA_KEY = base64.stringify(new Uint8Array(32).fill(0xcd))
const SYNC_HEX = base16.stringify(base64.parse(SYNC_KEY)).toLowerCase()
const ASK: WalletRequesterOptions = {
  displayName: 'Bob Peer',
  walletType: VAULT
}

const share = (over: object = {}, name = 'Work vault'): unknown => ({
  version: 1,
  senderName: 'Alice Phone',
  wallets: [
    {
      id: 'w1',
      type: VAULT,
      mode: 'spend',
      keys: { dataKey: DATA_KEY, name, syncKey: SYNC_KEY, ...over }
    }
  ]
})

interface FakeLobby {
  lobbyId: string
  replies: unknown[]
  closed: boolean
  /** As core does it: it tells of the reply first, and then lists it. */
  reply: (data: unknown) => Promise<void>
  fail: (error: Error) => void
}

interface FakeCore {
  openContext: OpenContext
  opened: OpenContextOptions[]
  lobbies: FakeLobby[]
  /** What was sent to each lobby. */
  sent: Array<[string, unknown]>
  /** What happened to the contexts, lobbies and repos, in order. */
  events: string[]
  /** Lobbies that are gone. */
  gone: Set<string>
}

const settle = async (): Promise<void> => {
  await new Promise(resolve => setImmediate(resolve))
}

/** The part of edge-core-js that the requesters use. */
function fakeCore(): FakeCore {
  const core: FakeCore = {
    opened: [],
    lobbies: [],
    sent: [],
    events: [],
    gone: new Set(),
    async openContext(opts) {
      core.opened.push(opts)
      mkdirSync(opts.path)
      const files = new Map<string, string>()
      const $internalStuff = {
        async makeLobby() {
          let tell = (): void => {}
          let tellError = (_error: Error): void => {}
          const lobby: FakeLobby = {
            lobbyId: `lobby${core.lobbies.length + 1}`,
            replies: [],
            closed: false,
            async reply(data) {
              tell()
              lobby.replies.push(data)
              await settle()
            },
            fail(error) {
              tellError(error)
            }
          }
          core.lobbies.push(lobby)
          return {
            lobbyId: lobby.lobbyId,
            get replies() {
              return lobby.replies
            },
            watch(_name: string, f: () => void) {
              tell = f
            },
            on(_name: string, f: (error: Error) => void) {
              tellError = f
            },
            close() {
              lobby.closed = true
              core.events.push(`close ${lobby.lobbyId}`)
            }
          }
        },
        async fetchLobbyRequest(lobbyId: string) {
          if (core.gone.has(lobbyId)) throw new Error('No such lobby')
          return { publicKey: new Uint8Array(1) }
        },
        async sendLobbyReply(
          lobbyId: string,
          _request: unknown,
          data: unknown
        ) {
          core.sent.push([lobbyId, data])
        },
        async syncRepo(key: Uint8Array) {
          core.events.push(`sync ${base16.stringify(key).toLowerCase()}`)
        },
        async getRepoDisklet() {
          return {
            async setText(path: string, text: string) {
              core.events.push(`write ${path}`)
              files.set(path, text)
            },
            async getText(path: string) {
              core.events.push(`read ${path}`)
              return files.get(path)
            }
          }
        }
      }
      const context: unknown = {
        $internalStuff,
        async close() {
          core.events.push('close context')
        }
      }
      return context as EdgeContext
    }
  }
  return core
}

interface Bench extends WalletRequesters {
  core: FakeCore
  lines: string[]
  runDir: string
}

function bench(): Bench {
  const core = fakeCore()
  const lines: string[] = []
  const runDir = mkdtempSync(join(tmpdir(), 'wallet-requester-'))
  const requesters = makeWalletRequesters({
    hosts: STACK.hosts,
    key: { apiKey: 'key', apiSecret: '' },
    log: line => lines.push(hide(line)),
    openContext: core.openContext,
    runDir
  })
  return { ...requesters, core, lines, runDir }
}

afterEach(() => {
  forgetAll()
})

describe('walletRequester', () => {
  it('answers a handshake with the type and a second lobby', async () => {
    const b = bench()
    const requester = await b.walletRequester(ASK)
    const [wallets, handshakes] = b.core.lobbies
    const link = new URL(requester.uri)
    assert.equal(link.pathname, `/request-wallets/${handshakes.lobbyId}`)
    assert.deepEqual(Object.fromEntries(link.searchParams), {
      name: 'Bob Peer',
      details: '1'
    })
    assert.equal(b.core.opened[0].path, join(b.runDir, 'wallet-requester-1'))
    assert.deepEqual(b.core.opened[0].pluginIds, [])

    // Every phone that asks gets an answer:
    await handshakes.reply({ version: 1, lobbyId: 'phone1' })
    await handshakes.reply({ version: 1, lobbyId: 'phone2' })
    const details = {
      version: 1,
      lobbyId: wallets.lobbyId,
      displayName: 'Bob Peer',
      walletType: VAULT
    }
    assert.deepEqual(b.core.sent, [
      ['phone1', details],
      ['phone2', details]
    ])
    assert.equal(requester.received(), undefined)
    await b.close()
  })

  it("returns a wallet's type and name, and never its keys", async () => {
    const b = bench()
    const requester = await b.walletRequester(ASK)
    await b.core.lobbies[0].reply(share())
    const received = requester.received() ?? []
    assert.deepEqual(
      received.map(wallet => Object.keys(wallet).sort()),
      [['name', 'readFile', 'type', 'writeFile']]
    )
    const [wallet] = received
    assert.equal(wallet.type, VAULT)
    assert.equal(wallet.name, 'Work vault')

    // A later reply changes nothing:
    await b.core.lobbies[0].reply(share({}, 'Another vault'))
    assert.equal(requester.received(), received)

    await wallet.writeFile('note.txt', 'hello')
    assert.equal(await wallet.readFile('note.txt'), 'hello')
    assert.deepEqual(b.core.events, [
      'write note.txt',
      `sync ${SYNC_HEX}`,
      `sync ${SYNC_HEX}`,
      'read note.txt'
    ])
    await b.close()
  })

  it('hides the keys from every later line, and not the name', async () => {
    const b = bench()
    await b.walletRequester(ASK)
    const said = `${SYNC_KEY} ${DATA_KEY} /store/${SYNC_HEX} Work vault`
    assert.equal(hide(said), said)
    await b.core.lobbies[0].reply(share())
    assert.equal(hide(said), '<hidden> <hidden> /store/<hidden> Work vault')
    assert.deepEqual(b.lines, [
      'wallet requester 1: received secrets-vault "Work vault"'
    ])
    await b.close()
  })

  it('hides the keys of a wallet that it cannot read', async () => {
    const b = bench()
    const requester = await b.walletRequester(ASK)
    await b.core.lobbies[0].reply(share({ name: 7, syncKey: 'not base64!' }))
    assert.equal(hide(`not base64! ${DATA_KEY}`), '<hidden> <hidden>')
    assert.throws(
      () => requester.received(),
      (error: unknown) => {
        assert.ok(error instanceof CheckpointFailure)
        assert.equal(
          error.message,
          'The phone sent something other than storage wallets with their keys'
        )
        return true
      }
    )
    // A good one that comes later does not make it pass:
    await b.core.lobbies[0].reply(share())
    assert.throws(() => requester.received(), CheckpointFailure)
    await b.close()
  })

  it('fails when a phone sends something other than a handshake', async () => {
    const b = bench()
    const requester = await b.walletRequester(ASK)
    await b.core.lobbies[1].reply({ version: 2, lobbyId: 'phone1' })
    assert.throws(() => requester.received(), {
      message: 'The phone sent something other than a handshake'
    })
    assert.deepEqual(b.core.sent, [])
    await b.close()
  })

  it('holds back its answers until it is told to answer', async () => {
    const b = bench()
    const requester = await b.walletRequester({ ...ASK, holdAnswers: true })
    const handshakes = b.core.lobbies[1]
    await handshakes.reply({ version: 1, lobbyId: 'phone1' })
    assert.equal(b.core.sent.length, 0)
    requester.answer()
    await settle()
    // From now on it answers at once:
    await handshakes.reply({ version: 1, lobbyId: 'phone2' })
    requester.answer()
    await settle()
    assert.deepEqual(
      b.core.sent.map(([lobbyId]) => lobbyId),
      ['phone1', 'phone2']
    )
    await b.close()
  })

  it('goes on when it cannot deliver an answer, or a lobby fails', async () => {
    const b = bench()
    const requester = await b.walletRequester(ASK)
    const [wallets, handshakes] = b.core.lobbies
    b.core.gone.add('phone1')
    await handshakes.reply({ version: 1, lobbyId: 'phone1' })
    handshakes.fail(new Error('Offline'))
    await handshakes.reply({ version: 1, lobbyId: 'phone2' })
    await wallets.reply(share())
    assert.equal(requester.received()?.length, 1)
    assert.deepEqual(b.lines.slice(0, 3), [
      'wallet requester 1: could not answer: No such lobby',
      'wallet requester 1: Offline',
      'wallet requester 1: answered a handshake'
    ])
    await b.close()
  })

  it('closes every requester, and makes none after', async () => {
    const b = bench()
    await b.walletRequester(ASK)
    await b.walletRequester(ASK)
    const disks = b.core.opened.map(({ path }) => path)
    assert.equal(new Set(disks).size, 2)
    assert.ok(disks.every(disk => existsSync(disk)))
    await b.close()
    assert.deepEqual(b.core.events, [
      'close lobby4',
      'close lobby3',
      'close context',
      'close lobby2',
      'close lobby1',
      'close context'
    ])
    assert.ok(!disks.some(disk => existsSync(disk)))
    await assert.rejects(b.walletRequester(ASK), HarnessError)
    // A second close has nothing left to do:
    await b.close()
    assert.equal(b.core.events.length, 6)
  })

  it('closes the rest when one step fails', async () => {
    const b = bench()
    await b.walletRequester(ASK)
    b.core.events.push = () => {
      throw new Error('stuck')
    }
    await b.close()
    assert.equal(
      b.lines.filter(line => line.endsWith('did not close: stuck')).length,
      3
    )
    assert.ok(!existsSync(b.core.opened[0].path))
  })
})

describe('a run with a wallet requester', () => {
  /** Runs a scenario that asks for a vault, and then does this. */
  async function run(
    then: string,
    cli = true
  ): Promise<{
    answer: Awaited<ReturnType<typeof runTest>>
    core: FakeCore
    events: string[]
    lines: string[]
  }> {
    const fake = fakeMason()
    await fake.target()
    fake.devices.addPhone({ id: 'phone-1@lab', platform: 'ios' })
    const { checkout, testFile, harness } = fixtureCheckout({
      spec: `
export default {
  id: 'wallets/share/asks', fixtures: ['hello'], ${cli ? 'cli: true,' : ''}
  surfaces: {
    'ios-app': { devices: [{ role: 'phone', needs: { class: 'ios-phone' }, simulator: 'never' }] }
  },
  scenarios: {
    hello: async ctx => {
      ${then}
    }
  }
}`
    })
    const core = fakeCore()
    const deps = runDeps(fake, {
      load: file => loadSpec(file, { checkout, harness }),
      openContext: core.openContext
    })
    const answer = await runTest(deps, {
      file: testFile,
      withs: [],
      excludeDevices: [],
      acceptGoldens: [],
      apps: {},
      stack: 'p07'
    })
    return { answer, core, events: deps.events, lines: deps.lines }
  }

  const asks = `await ctx.walletRequester(${JSON.stringify(ASK)})`

  it('closes it when the scenario ends, also after a failure', async () => {
    const passed = await run(asks)
    assert.equal(passed.answer.status, 'passed', passed.answer.reason)
    const failed = await run(`${asks}; throw new Error('no picker')`)
    assert.equal(failed.answer.status, 'failed', failed.answer.reason)
    assert.equal(failed.answer.reason, 'no picker')
    for (const { answer, core } of [passed, failed]) {
      assert.equal(core.opened.length, 1)
      assert.ok(core.opened[0].path.startsWith(answer.runDir))
      assert.ok(!existsSync(core.opened[0].path))
      assert.ok(core.lobbies.every(lobby => lobby.closed))
      assert.deepEqual(core.events.at(-1), 'close context')
    }
  })

  it('gives none to a spec without cli: true', async () => {
    const { answer, core } = await run(
      `if (ctx.walletRequester !== undefined) throw new Error('it has one')`,
      false
    )
    assert.equal(answer.status, 'passed', answer.reason)
    assert.equal(core.opened.length, 0)
  })
})
