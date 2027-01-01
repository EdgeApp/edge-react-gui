import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, it } from 'node:test'

import type { RunNote } from './escrow'
import { selftestEscrow } from './escrowCli'
import { SELFTEST_AMOUNT, type SelftestDeps } from './escrowSelftest'
import { forgetAll } from './redact'
import { refusal } from './test/escrowBench'
import {
  checkNoKeys,
  drive,
  type FakeFundedPeer,
  type FundedBench,
  fundedBench,
  giveFunds
} from './test/fakeFundedPeer'
import { fakeMason } from './test/fakeMason'
import { runDeps, STACK } from './test/fakeRun'

afterEach(() => {
  forgetAll()
})

const LANES = ['selftest-wif', 'selftest-wallet']
/** The highest fee that Litecoin's plugin gives a sweep of one coin. */
const HIGH_FEE = 72000

interface Bench {
  deps: ReturnType<typeof runDeps>
  funds: FundedBench
  run: () => Promise<number>
  /** The one peer that was opened. */
  peer: () => FakeFundedPeer
  /** What the two run.json say, the one-run key's first. */
  notes: (place: string) => RunNote[]
}

function makeBench(over: Partial<SelftestDeps> = {}): Bench {
  const funds = fundedBench()
  funds.pool.otherwise = { outcome: 'recovered' }
  const deps = runDeps(fakeMason())
  giveFunds(deps, funds)
  deps.say = funds.deps.say
  deps.config.runsDir = mkdtempSync(join(tmpdir(), 'edge-e2e-selftest-'))
  Object.assign(deps, over)
  return {
    ...{ deps, funds },
    run: async () =>
      await drive(
        funds,
        selftestEscrow(deps, { stack: 'p07', checkout: '/no/checkout' })
      ),
    peer: () => funds.peers[funds.peers.length - 1],
    notes: place => {
      const names = funds
        .objects()
        .filter(name => name.startsWith(place) && name.endsWith('/run.json'))
        .map(name => funds.runOf(name.split('/')[1], place))
      return LANES.flatMap(lane => names.filter(run => run.lane === lane))
    }
  }
}

describe('escrow selftest', () => {
  it('escrows both keys, pays them, and brings both folders home', async () => {
    const { deps, funds, run, peer, notes } = makeBench()
    const atPay: string[][] = []
    const { fund } = funds.client
    funds.client.fund = async ask => {
      atPay.push(funds.objects())
      return await fund(ask)
    }
    assert.equal(await run(), 0, funds.lines.join('\n'))

    // Both keys were there before the first payment, each in its own folder:
    for (const objects of atPay) {
      const files = objects.filter(name => !name.endsWith('/run.json'))
      assert.equal(files.length, 2)
      assert.equal(new Set(files.map(name => name.split('/')[1])).size, 2)
    }
    const { asked, pool } = funds
    assert.deepEqual(
      asked.funds.map(({ lane, scenario, surface, currency, nativeAmount }) => [
        ...[lane, scenario, surface, currency, nativeAmount]
      ]),
      LANES.map(lane => [lane, 'selftest', 'none', 'litecoin', '200000'])
    )
    assert.ok(Number(SELFTEST_AMOUNT) > 2 * HIGH_FEE)
    const [wallet] = peer().wallets.values()
    assert.equal(asked.funds[1].address, wallet.address)

    assert.equal(pool.recovers.length, 2)
    const swept = notes('swept')
    assert.deepEqual(
      swept.map(({ ended, keys }) => [
        ended?.passed,
        keys.length,
        keys[0].kind
      ]),
      [
        [true, 1, 'wif'],
        [true, 1, 'wallet']
      ]
    )
    assert.equal(asked.funds[0].address, swept[0].keys[0].address)
    assert.deepEqual(
      funds.objects().filter(name => !name.startsWith('swept/')),
      []
    )
    assert.ok(peer().isWithheld())
    assert.ok(deps.events.includes('cli close'))
    checkNoKeys(funds)
  })

  it('asks for nothing before the peer shows the payment', async () => {
    const { funds, run, peer, notes } = makeBench()
    funds.answers.fund = async ({ requestId }) => ({
      ...{ id: requestId, txid: `tx${funds.asked.funds.length}` },
      ...{ feeNative: '10', feeUsd: 0.01 }
    })
    let looks = 0
    const { client } = funds
    const { fund, recover } = client
    client.recover = async ask => {
      assert.ok(looks > 3, 'it did not wait')
      assert.ok(notes('open').every(({ ended }) => ended?.passed === true))
      return await recover(ask)
    }
    client.fund = async ask => {
      peer().onCall = async command => {
        if (command !== 'get-transactions') return
        assert.equal(funds.pool.recovers.length, 0)
        assert.ok(notes('open').every(({ ended }) => ended == null))
        // The other one's payment is not the wallet's:
        const [{ walletId }] = peer().wallets.values()
        if (++looks === 2) peer().receive(walletId, 'litecoin', '1', 'tx1')
        if (looks === 4) peer().receive(walletId, 'litecoin', '1', 'tx2')
      }
      return await fund(ask)
    }
    assert.equal(await run(), 0, funds.lines.join('\n'))
    assert.equal(looks, 4)
  })

  it('exits 1 when one folder is left, and says why', async () => {
    const { funds, run, notes } = makeBench()
    funds.pool.onRecover = async ({ keys: [{ name, wif }] }) => {
      if (wif == null) return undefined
      const why = { outcome: 'failed', reason: 'refused by the engine' }
      return {
        recovered: false,
        results: [{ name, sent: [], dust: [], ...why }]
      }
    }
    assert.equal(await run(), 1)
    assert.equal(notes('swept')[0].lane, 'selftest-wallet')
    const [{ lane, opened }] = notes('open')
    assert.equal(lane, 'selftest-wif')
    assert.ok(
      funds.lines.includes(
        `${opened}-selftest-wif-none: left: refused by the engine`
      )
    )
  })

  it('exits 2 when the pool goes down on the way home', async () => {
    const { funds, run, notes } = makeBench()
    funds.pool.onRecover = async () => {
      throw refusal('engine unavailable', true)
    }
    assert.equal(await run(), 2)
    assert.equal(notes('open').length, 2)
  })

  it('leaves both folders to a sweep when the payment is never shown', async () => {
    const { deps, funds, run, notes } = makeBench()
    funds.answers.fund = async () => ({
      ...{ id: 'id', txid: 'never', feeNative: '10', feeUsd: 0.01 }
    })
    await assert.rejects(run(), {
      name: 'Blocked',
      message: 'the wallet does not show its payment after 30 minutes'
    })
    assert.equal(funds.pool.recovers.length, 0)
    const open = notes('open')
    assert.deepEqual(
      open.map(({ ended, funds: [{ state, txid }] }) => [ended, state, txid]),
      [
        [undefined, 'paid', 'never'],
        [undefined, 'paid', 'never']
      ]
    )
    for (const { opened, lane } of open) {
      assert.ok(
        funds.lines.includes(`${opened}-${lane}-none: stays under open/`)
      )
    }
    assert.ok(deps.events.includes('cli close'))
  })

  it('notes a payment that was refused, and makes no other', async () => {
    const { funds, run, notes } = makeBench()
    funds.answers.fund = async () => {
      const refused = refusal('blocked: pool budget')
      refused.failure.mayHavePaid = false
      throw refused
    }
    await assert.rejects(run(), /pool budget/)
    assert.equal(funds.asked.funds.length, 1)
    assert.deepEqual(
      notes('open').map(run => run.funds.map(({ state }) => state)),
      [['refused'], []]
    )
  })

  it('makes nothing when the pool or the stack cannot serve it', async () => {
    const poor = makeBench()
    poor.funds.client.budget = async () => ({
      ...(await poor.funds.deps.pool.budget()),
      ...{ ranToday: [], balances: [] }
    })
    await assert.rejects(
      poor.run(),
      /^Blocked: the fund pool holds no litecoin/
    )
    const old = makeBench({ readStack: async () => STACK })
    await assert.rejects(old.run(), { name: 'Blocked' })
    for (const { funds, deps } of [poor, old]) {
      assert.deepEqual(funds.objects(), [])
      assert.deepEqual(deps.events, ['funds'])
    }
  })

  /** Has the CLI session do something as it closes. */
  const onClose = ({ deps }: Bench, close: (runDir: string) => void): void => {
    const { edgeCli } = deps
    deps.edgeCli = async checkout => {
      const { open } = await edgeCli(checkout)
      return {
        open: options => ({
          ...open(options),
          close: async () => {
            close(options.runDir)
          }
        })
      }
    }
  }
  /** Leaves a wallet's key in the log of its session. */
  const leak = (bench: Bench): void => {
    onClose(bench, runDir => {
      const [{ keys }] = bench.peer().wallets.values()
      writeFileSync(join(runDir, 'cli.log'), JSON.stringify(keys))
    })
  }

  it('is a harness error when a file that it wrote has a key', async () => {
    const bench = makeBench()
    leak(bench)
    await assert.rejects(bench.run(), { name: 'HarnessFault' })
    // What became of the money is told all the same:
    const { lines } = bench.funds
    assert.equal(lines.filter(line => line.endsWith(': swept')).length, 2)
  })

  it('searches its files after a failure too, and says both', async () => {
    const bench = makeBench()
    leak(bench)
    bench.funds.answers.fund = async () => {
      throw refusal('blocked: pool budget')
    }
    await assert.rejects(bench.run(), {
      name: 'HarnessFault',
      message: /pool budget; a one-run key is in cli\.log$/
    })
  })

  it('goes on when the CLI session does not close', async () => {
    for (const isPaid of [true, false]) {
      const bench = makeBench()
      onClose(bench, () => {
        throw new Error('no such home')
      })
      if (!isPaid) {
        bench.funds.answers.fund = async () => {
          throw refusal('blocked: pool budget')
        }
      }
      if (isPaid) assert.equal(await bench.run(), 0)
      else await assert.rejects(bench.run(), /pool budget$/)
      assert.ok(
        bench.funds.lines.includes(
          'the CLI session did not close: no such home'
        )
      )
    }
  })

  it("tells the pool's own error when the note of it fails as well", async () => {
    const { funds, run } = makeBench()
    funds.answers.fund = async () => {
      const { onCall } = funds.s3
      funds.s3.onCall = (method, name) => {
        onCall(method, name)
        if (method === 'PUT') throw new Error('The Space is away')
      }
      throw refusal('unresolved')
    }
    await assert.rejects(run(), /the fund pool answered: unresolved/)
    assert.ok(funds.lines.some(line => line.includes('did not take open/')))
  })
})
