// The finished service as a process of its own, on the real clock, beside a
// fake engine: what a kill leaves behind, and what a stop finishes.

import assert from 'node:assert/strict'
import { type ChildProcess, spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, afterEach, beforeEach, describe, it } from 'node:test'

import {
  makePeriodicTask,
  type PeriodicTask
} from '../../src/util/PeriodicTask'
import { realClock } from './engineClient'
import { dayOf, monthOf } from './ledger'
import { FakeEngine, type FakeRoute } from './test/fakeEngine'
import { RUN } from './test/helpers'
import {
  chainSettings,
  freePort,
  type Install,
  installPool,
  TS_CHILD
} from './test/install'
import { callService, KEY, type Reply } from './test/service'

const CLI = join(__dirname, 'cli.ts')
const CHECKOUT = join(__dirname, '..', '..')

const root = mkdtempSync(join(tmpdir(), 'fund-pool-live-'))
let counter = 0

after(() => {
  rmSync(root, { recursive: true, force: true })
})

interface Ended {
  code: number | null
  signal: string | null
}

/** A command of the service's, as a process. */
class Running {
  text = ''
  readonly child: ChildProcess
  readonly ended: Promise<Ended>

  constructor(pool: Install, ...argv: string[]) {
    this.child = spawn(
      process.execPath,
      [...TS_CHILD, CLI, ...argv, '--config', pool.configPath],
      { cwd: CHECKOUT, stdio: ['ignore', 'pipe', 'pipe'] }
    )
    for (const stream of [this.child.stdout, this.child.stderr]) {
      stream?.on('data', part => {
        this.text += String(part)
      })
    }
    this.ended = new Promise(resolve => {
      this.child.on('close', (code, signal) => {
        resolve({ code, signal })
      })
    })
  }

  /** Waits for words in what it prints. */
  async says(words: string): Promise<void> {
    const { stdout } = this.child
    while (!this.text.includes(words)) {
      const more = new Promise(resolve => stdout?.once('data', resolve))
      const over = this.ended.then(() => 'over')
      if ((await Promise.race([more, over])) === 'over') {
        throw new Error(`It ended first: ${this.text}`)
      }
    }
  }
}

describe('the service as a process', () => {
  let pool: Install
  let fake: FakeEngine
  let polls: PeriodicTask
  let port: number
  const services: Running[] = []

  beforeEach(async () => {
    port = await freePort()
    const chains = {
      litecoin: chainSettings('litecoin'),
      dogecoin: chainSettings('dogecoin')
    }
    pool = installPool(join(root, String(++counter)), { port, chains })
    fake = new FakeEngine({ runDir: pool.engineRunDir, clock: realClock })
    await fake.start()
    for (const pluginId of Object.keys(chains)) {
      const { address } = fake.addWallet({
        id: `${pluginId}Funding`,
        pluginId
      })
      for (let i = 0; i < 4; ++i) {
        fake.chain(pluginId).add(address, null, BigInt(1e9))
      }
    }
    fake.pollAll()
    polls = makePeriodicTask(() => {
      fake.pollAll()
    }, 50)
    polls.start()
  })

  afterEach(async () => {
    polls.stop()
    for (const { child, ended } of services.splice(0)) {
      child.kill('SIGKILL')
      await ended
    }
    await fake.stop()
  })

  const start = async (): Promise<Running> => {
    const service = new Running(pool, 'serve')
    services.push(service)
    await service.says('The service has started')
    return service
  }

  /** Runs a command to its end. */
  const type = async (...argv: string[]): Promise<Ended & { text: string }> => {
    const running = new Running(pool, ...argv)
    return { ...(await running.ended), text: running.text }
  }

  const fund = async (requestId: string, over: object = {}): Promise<Reply> =>
    await callService(port, 'POST /fund', {
      body: {
        requestId,
        currency: 'litecoin',
        address: 'payee',
        nativeAmount: '10000',
        ...RUN,
        ...over
      }
    })

  /** Resolves when the engine has been asked for something. */
  const asked = async (route: FakeRoute): Promise<void> => {
    await new Promise<void>(resolve => {
      fake.onCall = name => {
        if (name === route) resolve()
      }
    })
  }

  const kinds = (): string[] =>
    readFileSync(
      join(pool.ledgerDir, `${monthOf(dayOf(new Date()))}.jsonl`),
      'utf8'
    )
      .trimEnd()
      .split('\n')
      .map(line => JSON.parse(line).kind)

  it('is killed after the broadcast, and neither forgets the payment nor repeats it', async () => {
    const first = await start()
    // Before the payment, since a poll can show it at once:
    const wallet = fake.wallet('litecoinFunding')
    wallet.held.add('balance')
    fake.next('broadcastTx', { how: 'work, then hang' })
    const broadcast = asked('broadcastTx')
    const lost = fund('one').catch(() => 'no answer')
    await broadcast
    first.child.kill('SIGKILL')
    assert.equal((await first.ended).signal, 'SIGKILL')
    assert.equal(await lost, 'no answer')
    assert.deepEqual(kinds(), ['month', 'intent'])

    // The engine forgets it too, so only a person can tell what became of it:
    const second = await start()
    assert.match(second.text, /with 1 open payment\n/)
    const { body: budget } = await callService(port, 'GET /budget')
    assert.ok(budget.day.spent > 0)
    assert.equal(budget.day.reserved, 0)
    const [open] = budget.unresolved
    assert.equal(budget.unresolved.length, 1)

    const repeat = await fund('one')
    assert.equal(repeat.status, 409)
    assert.deepEqual(
      [repeat.body.code, repeat.body.id],
      ['unresolved', open.id]
    )
    const other = await fund('two')
    assert.deepEqual([other.status, other.body.code], [409, 'wallet on hold'])
    assert.equal(fake.count('broadcastTx'), 1)
    assert.equal(fake.chain('litecoin').txs.length, 1)

    // Not beside the service, whose state is its own:
    const early = await type('settle', open.id, '--sent', open.txid)
    assert.equal(early.code, 1)
    assert.match(early.text, /in use by another process/)
    second.child.kill('SIGTERM')
    assert.deepEqual(await second.ended, { code: 0, signal: null })
    const settled = await type('settle', open.id, '--sent', open.txid)
    assert.equal(settled.code, 0, settled.text)

    wallet.held.clear()
    await start()
    const after = await callService(port, 'GET /budget')
    assert.deepEqual(after.body.unresolved, [])
    assert.equal(after.body.day.spent, budget.day.spent)
    const known = await fund('one')
    assert.deepEqual([known.status, known.body.txid], [200, open.txid])
    assert.equal(fake.count('broadcastTx'), 1)
  })

  it('finishes a payment that has its intent when it is stopped, and makes no other', async () => {
    const service = await start()
    fake.next('broadcastTx', { how: 'slow', ms: 300 })
    const broadcast = asked('broadcastTx')
    const paid = fund('one')
    await broadcast
    const queued = fund('two', { address: 'other' })
    // Its request has come when a later one is answered:
    await callService(port, 'GET /wallets')
    service.child.kill('SIGTERM')

    const [first, second] = await Promise.all([paid, queued])
    assert.equal(first.status, 200)
    assert.deepEqual([second.status, second.body.code], [503, 'stopping'])
    assert.deepEqual(await service.ended, { code: 0, signal: null })
    assert.deepEqual(kinds(), ['month', 'intent', 'sent', 'saved'])
    assert.equal(fake.chain('litecoin').txs.length, 1)
    assert.match(service.text, /The service has stopped\n$/)
  })

  it('answers and stops as ever once nobody reads its log', async () => {
    const service = await start()
    service.child.stdout?.destroy()
    service.child.stderr?.destroy()
    // Each of these writes a line:
    for (const id of ['one', 'two', 'three']) {
      assert.equal((await fund(id)).status, 200)
    }
    assert.equal((await callService(port, 'GET /budget')).status, 200)
    const exited = new Promise(resolve => {
      service.child.on('exit', (code, signal) => {
        resolve({ code, signal })
      })
    })
    service.child.kill('SIGTERM')
    assert.deepEqual(await exited, { code: 0, signal: null })
    assert.equal(fake.chain('litecoin').txs.length, 3)
  })

  it('touches the session, looks at its chains, and prints no secret', async () => {
    const touched = asked('touch')
    const service = await start()
    await touched
    assert.equal((await fund('one')).status, 200)
    assert.equal(
      (await callService(port, 'GET /budget', { authorization: null })).status,
      401
    )
    const { body } = await callService(port, 'GET /budget')
    assert.equal(body.engine.state, 'ready')
    assert.equal(body.engine.lastTouch.ok, true)
    service.child.kill('SIGINT')
    assert.equal((await service.ended).code, 0)
    for (const secret of [KEY, fake.token, fake.sessionId, 'payee']) {
      assert.ok(!service.text.includes(secret))
    }
    assert.match(service.text, /"route":"POST \/fund","status":200/)
  })
})
