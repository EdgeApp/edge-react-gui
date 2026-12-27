import assert from 'node:assert/strict'
import { chmodSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { inspect } from 'node:util'

import {
  ENGINE_ROUTES,
  EngineClient,
  EngineRefused,
  EngineUnavailable,
  loopback,
  realClock,
  type RouteName
} from './engineClient'
import { EACH_ROUTE } from './test/eachRoute'
import type { Fault } from './test/fakeEngine'
import { closingPools, type Pool } from './test/helpers'

const SECONDS = 1000

const openPool = closingPools()

const poolOf = async (...plugins: string[]): Promise<Pool> =>
  await openPool(undefined, plugins)

const unavailable = (error: unknown): boolean =>
  error instanceof EngineUnavailable && error.code === 'engine unavailable'

const NAMES = Object.keys(ENGINE_ROUTES) as RouteName[]

const refuse = (code: string, message = 'No', status = 500): Fault => ({
  how: 'refuse',
  status,
  code,
  message
})

describe('engineClient', () => {
  it('reads what the engine answers', async () => {
    const pool = await poolOf('base')
    const { engine, fake, clock } = pool
    fake.tokens.set('base base-usdcId', { code: 'USDC', decimals: 6 })
    const wallet = pool.addWallet('base', 'spend', BigInt(5000))
    fake.poll(wallet)

    const list = await clock.run(engine.currencyWallets())
    assert.deepEqual(
      list.currencyWallets.map(({ walletId }) => walletId),
      ['baseFunding', 'spend']
    )
    const tokens = await clock.run(engine.walletTokens('spend'))
    assert.deepEqual(tokens.allTokens['base-usdcId'], {
      currencyCode: 'USDC',
      denominations: [{ name: 'USDC', multiplier: '1000000' }]
    })
    assert.deepEqual(await clock.run(engine.balances('spend')), [
      {
        tokenId: null,
        nativeAmount: '5000',
        displayAmount: '0.000000000000005'
      },
      {
        tokenId: 'base-usdcId',
        nativeAmount: '1000000000',
        displayAmount: '1000'
      }
    ])
    assert.equal(await clock.run(engine.countTransactions('spend', null)), 0)
    await clock.run(engine.enableTokens('spend', []))
    assert.deepEqual(fake.wallet('spend').enabledTokenIds, [])
    const made = await clock.run(
      engine.createWallet({
        walletType: 'wallet:base',
        name: 'made',
        importText: 'seed words'
      })
    )
    assert.equal(made.name, 'made')
    assert.deepEqual(await clock.run(engine.rawPrivateKey(made.walletId)), {
      baseMnemonic: 'seed words',
      format: undefined,
      coinType: undefined
    })
    await clock.run(engine.rename(made.walletId, 'another name'))
    assert.equal(fake.wallet(made.walletId).name, 'another name')
    assert.equal(fake.running, 3)
    await clock.run(engine.setArchived(made.walletId, true))
    assert.equal(fake.running, 2)
    fake.wallet('spend').loaded = false
    const { unloadedWallets } = await clock.run(engine.currencyWallets())
    assert.deepEqual(unloadedWallets, [
      { walletId: 'spend', walletType: 'wallet:base' }
    ])
  })

  it('changes the state of one wallet at a time, whoever asks', async () => {
    const { engine, fake, clock } = await poolOf('base')
    const ids = ['back', 'one', 'two', 'three', 'four', 'stays']
    for (const id of ids) {
      fake.addWallet({ id, pluginId: 'base' }).archived = id === 'back'
    }
    const live = (): string[] => ids.filter(id => !fake.wallet(id).archived)
    // One is refused, and one is never answered. Neither holds up the others:
    fake.next(
      'changeWalletStates',
      { how: 'slow', ms: SECONDS },
      refuse('NETWORK_ERROR'),
      { how: 'hang' }
    )
    const asked: string[] = []
    const change = async (id: string): Promise<string> =>
      await engine
        .setArchived(id, id !== 'back', () => {
          asked.push(`${id} ${fake.count('changeWalletStates')}`)
          return id !== 'stays'
        })
        .then(String, (error: unknown) =>
          error instanceof EngineRefused ? 'refused' : 'unavailable'
        )
    const started = clock.now().getTime()
    const ended = await clock.run(
      Promise.all(ids.map(async id => await change(id)))
    )
    assert.deepEqual(ended, [
      ...['true', 'refused', 'unavailable', 'true', 'true', 'false']
    ])
    assert.deepEqual(live(), ['back', 'one', 'two', 'stays'])
    // Each is asked at its turn, when the calls before it are over:
    assert.deepEqual(asked, [
      ...['back 0', 'one 1', 'two 2', 'three 3', 'four 4', 'stays 5']
    ])
    assert.ok(clock.now().getTime() - started < 32 * SECONDS)
    // What throws at its turn changes nothing, and holds up no other:
    const thrown = engine.setArchived('one', true, () => {
      throw new Error('Not now')
    })
    const next = engine.setArchived('two', true)
    await assert.rejects(clock.run(thrown), /Not now/)
    assert.equal(await clock.run(next), true)
    assert.deepEqual(live(), ['back', 'one', 'stays'])
  })

  it('can lose a change to one that passed its limit, as core does', async () => {
    const { engine, fake, clock } = await poolOf('base')
    for (const id of ['back', 'late', 'new']) {
      fake.addWallet({ id, pluginId: 'base' }).archived = id === 'back'
    }
    fake.writes.push(40 * SECONDS)
    const late = engine.setArchived('late', true)
    const back = engine.setArchived('back', false)
    await assert.rejects(clock.run(late), /passed its limit/)
    assert.equal(await clock.run(back), true)
    assert.equal(fake.wallet('back').archived, false)
    await clock.pass(15 * SECONDS)
    assert.equal(fake.wallet('back').archived, true)
    assert.equal(fake.wallet('late').archived, true)
    // The first change of a wallet is written, whatever it is:
    for (const [id, seconds] of [
      ['new', 5],
      ['new', 0]
    ] as const) {
      fake.writes.push(5 * SECONDS)
      const since = clock.now().getTime()
      await clock.run(engine.setArchived(id, false))
      const took = (clock.now().getTime() - since) / SECONDS
      assert.equal(Math.floor(took), seconds)
      fake.writes.length = 0
    }
  })

  it('never reads a funding wallet’s key, by its id or a beginning of it', async () => {
    const pool = await poolOf('base', 'litecoin')
    for (const id of ['baseFunding', 'litecoinFunding', 'liteco', 'b', '']) {
      await assert.rejects(pool.engine.rawPrivateKey(id), /never read/)
    }
    assert.equal(pool.fake.calls.length, 0)
  })

  it('needs private, whole run files, and says nothing of what they hold', async () => {
    const pool = await poolOf('base')
    const { fake, engine, dir } = pool
    const run = join(dir, 'engine', 'engine.json')
    const session = join(dir, 'engine', 'session.json')
    const spoils: Array<[string, () => void, RegExp]> = [
      [
        'a wide-open run file',
        () => {
          chmodSync(run, 0o640)
        },
        /engine\.json .*open to other users/
      ],
      [
        'a wide-open session file',
        () => {
          chmodSync(session, 0o604)
        },
        /session\.json .*open to other users/
      ],
      [
        'no run file',
        () => {
          rmSync(run)
        },
        /engine\.json .*missing/
      ],
      [
        'no session file',
        () => {
          rmSync(session)
        },
        /session\.json .*missing/
      ],
      [
        'no JSON',
        () => {
          writeFileSync(run, `{"tcpToken":"${fake.token}`)
        },
        /engine\.json is malformed/
      ],
      [
        'no port',
        () => {
          fake.writeRunFile('engine.json', { tcpToken: 'a' })
        },
        /engine\.json is malformed/
      ],
      [
        'a null port',
        () => {
          fake.writeRunFile('engine.json', { tcpPort: null, tcpToken: 'a' })
        },
        /engine\.json is malformed/
      ],
      [
        'no token',
        () => {
          fake.writeRunFile('engine.json', { tcpPort: 1 })
        },
        /engine\.json is malformed/
      ],
      [
        'an empty session',
        () => {
          fake.writeRunFile('session.json', { sessionId: '' })
        },
        /session\.json is malformed/
      ]
    ]
    for (const [what, spoil, words] of spoils) {
      fake.writeRunFiles()
      await pool.clock.run(engine.touch())
      const calls = fake.calls.length
      spoil()
      await assert.rejects(engine.touch(), (error: Error) => {
        assert.ok(unavailable(error), what)
        assert.match(error.message, words)
        assert.ok(!error.message.includes(dir))
        return true
      })
      assert.equal(fake.calls.length, calls)
    }
  })

  it('picks up a restarted engine’s credentials by itself', async () => {
    const pool = await poolOf('base')
    const { engine, fake, clock } = pool
    await clock.run(engine.touch())
    await clock.run(engine.touch())
    assert.equal(engine.restarts, 0)
    fake.restart()
    await clock.run(engine.touch())
    assert.equal(engine.restarts, 1)
    assert.equal(fake.count('touch'), 3)
  })

  it('has a limit for every route, and is unavailable past it', async () => {
    const minute = 60000
    const limits: Partial<Record<RouteName, number>> = {
      resync: minute,
      getTransactions: minute,
      getMaxSpendable: minute,
      makeSpend: minute,
      broadcastTx: minute,
      sweepPrivateKeys: 3 * minute,
      createCurrencyWallet: 2 * minute
    }
    for (const name of NAMES) {
      const pool = await poolOf('base')
      pool.addWallet('base', 'spend', BigInt(1e6))
      pool.fake.next(name, { how: 'hang' })
      const work = assert.rejects(EACH_ROUTE[name](pool.engine), error => {
        assert.ok(unavailable(error))
        assert.match(String(error), /passed its limit/)
        return true
      })
      const minutes = await pool.clock.minutes(work)
      await work
      assert.equal(minutes * minute, limits[name] ?? minute / 2, name)
      assert.equal(ENGINE_ROUTES[name].limitMs, limits[name] ?? minute / 2)
    }
  })

  it('has one limit for all the pages of a read', async () => {
    const pool = await poolOf('litecoin')
    const chain = pool.fake.chain('litecoin')
    chain.add('payer', null, BigInt(1e9))
    for (let i = 0; i < 250; ++i) {
      chain.pay({
        from: 'payer',
        to: 'litecoinFundingAddress',
        amount: BigInt(10000)
      })
    }
    pool.fake.pollAll()
    const read = async (): Promise<number> => {
      const all = await pool.engine.transactions({
        walletId: 'litecoinFunding',
        tokenId: null
      })
      return new Set(all.map(({ txid }) => txid)).size
    }
    assert.equal(await pool.clock.run(read()), 250)
    assert.equal(pool.fake.count('getTransactions'), 3)

    const slow: Fault = { how: 'slow', ms: 25000 }
    pool.fake.next('getTransactions', slow, slow, slow)
    const work = assert.rejects(read(), unavailable)
    assert.equal(await pool.clock.minutes(work), 1)
    await work
  })

  it('stops reading at an empty page, whatever the total says', async () => {
    const pool = await poolOf('litecoin')
    pool.fake.next('getTransactions', {
      how: 'answer',
      body: { transactions: [], total: 7 }
    })
    const read = pool.engine.transactions({
      walletId: 'litecoinFunding',
      tokenId: null
    })
    assert.deepEqual(await pool.clock.run(read), [])
  })

  it('tells an engine that is not ready from one that refuses', async () => {
    const pool = await poolOf('base')
    const { engine, fake, clock } = pool
    for (const [code, sessionGone] of [
      ['INVALID_SESSION', true],
      ['SESSION_EXPIRED', true],
      ['UNAUTHORIZED', false],
      ['FORBIDDEN', false],
      ['ENGINE_SHUTTING_DOWN', false]
    ] as const) {
      fake.next('wallet', refuse(code))
      await clock.run(
        assert.rejects(engine.wallet('baseFunding'), error => {
          assert.ok(unavailable(error))
          assert.equal((error as EngineUnavailable).sessionGone, sessionGone)
          return true
        })
      )
    }
    fake.next('wallet', refuse('PENDING_FUNDS', 'Wait', 422))
    await clock.run(
      assert.rejects(engine.wallet('baseFunding'), {
        code: 'refused by the engine',
        engineCode: 'PENDING_FUNDS',
        engineMessage: 'Wait'
      })
    )
    fake.next('wallet', { how: 'answer', body: { walletId: 7 } })
    await clock.run(assert.rejects(engine.wallet('baseFunding'), unavailable))
  })

  it('is unavailable for an error in no known form, and with nobody there', async () => {
    const pool = await poolOf('base')
    const answers = [
      { status: 500, text: 'secret words' },
      { status: 404, text: '{"error":"secret words"}' },
      { status: 200, text: 'secret words' }
    ]
    const engine = new EngineClient({
      engineRunDir: join(pool.dir, 'engine'),
      fundingWalletIds: [],
      clock: pool.clock,
      transport: async () => answers[0]
    })
    while (answers.length > 0) {
      await assert.rejects(engine.wallet('spend'), error => {
        assert.ok(unavailable(error))
        assert.ok(!inspect(error).includes('secret'))
        return true
      })
      answers.shift()
    }
    const { port } = await new Promise<AddressInfo>(resolve => {
      const server = createServer()
      server.listen(0, '127.0.0.1', () => {
        const address = server.address() as AddressInfo
        server.close(() => {
          resolve(address)
        })
      })
    })
    pool.fake.writeRunFile('engine.json', { tcpPort: port, tcpToken: 'token' })
    await pool.clock.run(
      assert.rejects(pool.engine.touch(), /could not be reached/)
    )
  })

  it('has no token or session id in any error', async () => {
    const pool = await poolOf('base')
    const { fake } = pool
    const secrets = `${fake.token} and ${fake.sessionId}`
    for (const name of NAMES) {
      for (const fault of [
        refuse('INTERNAL_ERROR', secrets),
        refuse('INVALID_SESSION', secrets, 401),
        { how: 'answer', body: secrets },
        { how: 'hang' }
      ] satisfies Fault[]) {
        // These do not read their answer:
        const isUnread = [
          'touch',
          'resync',
          'renameWallet',
          'changeWalletStates',
          'changeEnabledTokenIds'
        ].includes(name)
        if (isUnread && fault.how === 'answer') continue
        fake.next(name, fault)
        await pool.clock.run(
          assert.rejects(EACH_ROUTE[name](pool.engine), error => {
            assert.ok(error instanceof Error)
            const text = inspect(error, { depth: 9, showHidden: true })
            assert.ok(!text.includes(fake.token), name)
            assert.ok(!text.includes(fake.sessionId), name)
            assert.ok(
              error.message.startsWith(ENGINE_ROUTES[name].path),
              error.message
            )
            return true
          })
        )
      }
    }
  })

  it('keeps the engine’s own words apart from the message', async () => {
    const pool = await poolOf('base')
    pool.fake.next('wallet', refuse('INTERNAL_ERROR', 'to an address'))
    await pool.clock.run(
      assert.rejects(pool.engine.wallet('baseFunding'), error => {
        assert.ok(error instanceof EngineRefused)
        assert.equal(error.engineMessage, 'to an address')
        assert.ok(!error.message.includes('address'))
        return true
      })
    )
  })

  it('has real timers, and a transport that ends with its signal', async () => {
    await new Promise<void>(resolve => {
      realClock.after(1, resolve)
    })
    realClock.after(1, () => {
      assert.fail('It was cancelled')
    })()
    assert.ok(Math.abs(realClock.now().getTime() - Date.now()) < 1000)

    const server = createServer((_request, response) => {
      response.write('half')
    })
    await new Promise<void>(resolve => {
      server.listen(0, '127.0.0.1', resolve)
    })
    const { port } = server.address() as AddressInfo
    const limit = new AbortController()
    const work = loopback(
      { port, method: 'GET', path: '/', headers: {} },
      limit.signal
    )
    setTimeout(() => {
      limit.abort()
    }, 20)
    await assert.rejects(work)
    server.closeAllConnections()
    server.close()
  })
})
