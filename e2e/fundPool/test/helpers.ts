// A fund pool on a fake engine and a clock that only the test moves. Time
// passes when nothing else can happen: every call to the engine is answered or
// parked, and the next thing due is a timer.

import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach } from 'node:test'

import { Budget } from '../budget'
import type { ChainConfig } from '../config'
import {
  type Clock,
  EngineClient,
  loopback,
  type Transport
} from '../engineClient'
import { Holdings } from '../holdings'
import { Leases } from '../leases'
import { initLedger, Ledger } from '../ledger'
import { PLUGIN_IDS, rulesOf } from '../plugins'
import { Prices } from '../prices'
import { Recoveries } from '../recover'
import { Requests } from '../requests'
import { type PaymentOrder, Spender } from '../spend'
import { Stopping } from '../stopping'
import { SessionKeeper, Upkeep } from '../upkeep'
import { WalletMaker } from '../walletMaker'
import { FakeEngine, type FakeWallet } from './fakeEngine'

const SECONDS = 1000

const nextLoop = async (): Promise<void> => {
  await new Promise<void>(resolve => setImmediate(resolve))
}

export class TestClock implements Clock {
  private time: number
  private order = 0
  private timers: Array<{ at: number; order: number; run: () => void }> = []
  /** The engine calls that are out, but for the parked ones. */
  readonly active = new Set<string>()

  constructor(start: string) {
    this.time = Date.parse(start)
  }

  readonly now = (): Date => new Date(this.time)

  after(ms: number, run: () => void): () => void {
    // A real one would run at once:
    if (ms >= 2 ** 31) throw new RangeError('Too long for a timer')
    const timer = { at: this.time + ms, order: ++this.order, run }
    this.timers.push(timer)
    return () => {
      this.timers = this.timers.filter(item => item !== timer)
    }
  }

  /** Waits until only a timer can make anything happen. */
  async idle(): Promise<void> {
    let quiet = 0
    while (quiet < 3) {
      await nextLoop()
      quiet = this.active.size === 0 ? quiet + 1 : 0
    }
  }

  /** Moves the time to the next timer and runs it, if one is due by then. */
  private fire(until: number): boolean {
    const [timer] = this.timers
      .filter(({ at }) => at <= until)
      .sort((a, b) => (a.at === b.at ? a.order - b.order : a.at - b.at))
    if (timer == null) return false
    this.timers = this.timers.filter(item => item !== timer)
    this.time = Math.max(this.time, timer.at)
    timer.run()
    return true
  }

  /** Lets time pass. */
  async pass(ms: number): Promise<void> {
    const until = this.time + ms
    await this.idle()
    while (this.fire(until)) await this.idle()
    this.time = until
  }

  /** Lets time pass until something is over. */
  async run<T>(work: Promise<T>): Promise<T> {
    const state = { over: false }
    const end = (): void => {
      state.over = true
    }
    work.then(end, end)
    const limit = this.time + 24 * 3600 * SECONDS
    await this.idle()
    while (!state.over) {
      if (!this.fire(limit)) throw new Error('Nothing will ever end this')
      await this.idle()
    }
    return await work
  }

  /** The minutes that something took. */
  async minutes(work: Promise<unknown>): Promise<number> {
    const start = this.time
    await this.run(work.catch(() => {}))
    return (this.time - start) / (60 * SECONDS)
  }
}

/** When a test begins, unless it says so. */
export const NOON = '2026-12-10T12:00:00.000Z'
export const DAY = '2026-12-10'

export const RUN = {
  runId: 'run-1',
  lane: 'lane-1',
  scenario: 'scenario-1',
  surface: 'surface-1'
}

/** The tokens the pool holds, by chain. */
export const TOKENS: Record<string, string> = {
  algorand: 'algo-usdc',
  base: 'base-usdc',
  ripple: 'xrp-rlusd',
  solana: 'sol-usdc',
  thorchainrune: 'tcy'
}

const root = mkdtempSync(join(tmpdir(), 'fund-pool-'))
process.on('exit', () => {
  rmSync(root, { recursive: true, force: true })
})
let counter = 0

/** What `Pool.pay` fills in. */
type Payment = Partial<PaymentOrder>

/**
 * The service's parts on a fake engine, with a funding wallet for each chain,
 * named as its plugin. Blocks and polls come every 20 seconds.
 */
export class Pool {
  readonly dir = join(root, `pool-${++counter}`)
  readonly ledgerDir = join(this.dir, 'ledger')
  readonly clock: TestClock
  readonly fake: FakeEngine
  readonly engine: EngineClient
  readonly prices: Prices
  readonly chains = new Map<string, ChainConfig>()
  readonly logs: string[] = []
  readonly log = (line: string): void => {
    this.logs.push(line)
  }

  ledger!: Ledger
  budget!: Budget
  requests!: Requests
  spender!: Spender
  stopping!: Stopping
  keeper!: SessionKeeper
  leases!: Leases
  recoveries!: Recoveries
  upkeep!: Upkeep
  readonly maxLeaseMinutes = 60
  /** Whether the test expects a funding wallet to be read again. */
  refreshes = false
  private callCount = 0

  constructor(start = NOON, plugins = PLUGIN_IDS) {
    this.clock = new TestClock(start)
    const { active } = this.clock
    // A call that passed its limit is no more, whatever the engine still does:
    const open = new Set<string>()
    this.fake = new FakeEngine({
      runDir: join(this.dir, 'engine'),
      clock: this.clock,
      onPark: (callId, parked) => {
        if (parked) active.delete(callId)
        else if (open.has(callId)) active.add(callId)
      }
    })
    const transport: Transport = async (request, signal) => {
      const callId = String(++this.callCount)
      open.add(callId)
      active.add(callId)
      const headers = { ...request.headers, 'x-test-call': callId }
      try {
        return await loopback({ ...request, headers }, signal)
      } catch (error: any) {
        // The computer has no free port. The client hides that, so end the test:
        if (error.code === 'EADDRNOTAVAIL') {
          process.nextTick(() => {
            throw error
          })
        }
        throw error
      } finally {
        open.delete(callId)
        active.delete(callId)
      }
    }
    for (const pluginId of plugins) {
      const token = TOKENS[pluginId]
      const asset = {
        maxFund: '1000000000000',
        floor: '0',
        dailyFunds: undefined
      }
      this.chains.set(pluginId, {
        pluginId,
        walletType: `wallet:${pluginId}`,
        fundingWalletId: `${pluginId}Funding`,
        feeCoinTopUp: undefined,
        spendWallets: undefined,
        activation: undefined,
        assets: new Map([
          [pluginId, { ...asset, tokenId: null }],
          ...(token == null
            ? []
            : ([[token, { ...asset, tokenId: `${token}Id` }]] as const))
        ])
      })
      this.addWallet(pluginId, `${pluginId}Funding`, BigInt(1e12))
      // Where a lane sends to, which is an open account already:
      this.fake.chain(pluginId).add('lane', null, BigInt(1e9))
    }
    this.engine = new EngineClient({
      engineRunDir: join(this.dir, 'engine'),
      fundingWalletIds: [...this.chains.values()].map(
        chain => chain.fundingWalletId
      ),
      clock: this.clock,
      transport
    })
    this.prices = new Prices(this.engine)
  }

  /** Starts the engine and the service, and has the chains move. */
  static async open(start?: string, plugins?: string[]): Promise<Pool> {
    const pool = new Pool(start, plugins)
    await pool.fake.start()
    initLedger(pool.ledgerDir, pool.clock.now())
    pool.startService()
    pool.fake.pollAll()
    const move = (): void => {
      pool.clock.after(20 * SECONDS, () => {
        for (const chain of pool.fake.chains.values()) chain.mine(5)
        pool.fake.pollAll()
        move()
      })
    }
    move()
    return pool
  }

  startService(): void {
    const { chains, engine, prices, clock, log } = this
    this.ledger = new Ledger(this.ledgerDir, clock.now)
    this.budget = new Budget(this.ledger, clock.now)
    this.requests = new Requests()
    this.stopping = new Stopping()
    this.keeper = new SessionKeeper(engine, clock)
    this.spender = new Spender({
      chains,
      engine,
      ledger: this.ledger,
      budget: this.budget,
      prices,
      requests: this.requests,
      clock,
      stopping: this.stopping,
      log
    })
    const { stopping } = this
    const shared = {
      chains,
      engine,
      ledger: this.ledger,
      requests: this.requests,
      spender: this.spender,
      holdings: new Holdings({
        engine,
        ledger: this.ledger,
        spender: this.spender,
        stopping
      }),
      maker: new WalletMaker({ engine, clock, stopping }),
      clock,
      stopping,
      log
    }
    this.leases = new Leases({ ...shared, budget: this.budget })
    this.recoveries = new Recoveries(shared)
    this.upkeep = new Upkeep(clock, log)
  }

  /** The upkeep's jobs for payments, spend wallets and recovery wallets. */
  startJobs(): void {
    const { leases, recoveries, spender, upkeep } = this
    upkeep.start('Open payments', async () => {
      await spender.reconcile()
    })
    upkeep.start('Funding wallets', async () => {
      await spender.refreshFunding()
    })
    leases.start(upkeep)
    recoveries.start(upkeep)
  }

  /** The service again, as another process that reads the same ledger. */
  restartService(): void {
    this.upkeep.stop()
    this.leases.stop()
    this.ledger.close()
    this.startService()
  }

  /** Stops it all, and fails if a call was made that never may be. */
  async close(): Promise<void> {
    this.upkeep.stop()
    this.ledger.close()
    await this.fake.stop()
    for (const { route, body } of this.fake.calls) {
      if (route !== 'resync') continue
      const id = String(body.walletId)
      if (!id.endsWith('Funding')) continue
      const { pluginId } = this.fake.wallet(id)
      if (!this.refreshes || rulesOf(pluginId).isBitcoinLike !== true) {
        throw new Error('A funding wallet was resynced')
      }
    }
  }

  addWallet(
    pluginId: string,
    id: string,
    coin: bigint,
    tokens = BigInt(1e9)
  ): FakeWallet {
    const chain = this.fake.chain(pluginId)
    const token = TOKENS[pluginId]
    const wallet = this.fake.addWallet({
      id,
      pluginId,
      enabledTokenIds: token == null ? [] : [`${token}Id`]
    })
    // A few coins on a chain that has them, so two payments can differ:
    const parts = chain.hasCoins ? 4 : 1
    for (let i = 0; i < parts; ++i) {
      chain.add(wallet.address, null, coin / BigInt(parts))
    }
    if (token != null) chain.add(wallet.address, `${token}Id`, tokens)
    return wallet
  }

  funding(pluginId: string): FakeWallet {
    return this.fake.wallet(`${pluginId}Funding`)
  }

  /** A `fund`, to a new address and under a new key unless told otherwise. */
  async pay(pluginId: string, over: Payment = {}): Promise<any> {
    const n = ++counter
    return await this.spender.pay({
      purpose: 'fund',
      key: `fund:${n}`,
      leaseId: null,
      chain: pluginId,
      currency: pluginId,
      address: `payee${n}`,
      // The least of every chain, and some more:
      nativeAmount: '2000000',
      run: RUN,
      ...over
    })
  }

  /** All that is on the disk, as lines. */
  lines(month = '2026-12'): any[] {
    return readFileSync(join(this.ledgerDir, `${month}.jsonl`), 'utf8')
      .trimEnd()
      .split('\n')
      .map(line => JSON.parse(line))
  }

  kinds(month?: string): string[] {
    return this.lines(month)
      .map(line => line.kind)
      .filter(kind => kind !== 'month' && kind !== 'next')
  }

  /** The payments a chain took out of its funding wallet. */
  sent(pluginId: string): Array<{ to: string; number?: bigint; txid: string }> {
    const { address } = this.funding(pluginId)
    return this.fake
      .chain(pluginId)
      .txs.filter(tx => tx.from === address)
      .map(({ to, number, txid }) => ({ to, number, txid }))
  }
}

/** For a file of tests: opens pools, and closes them all after each test. */
export function closingPools(): (
  ...args: Parameters<typeof Pool.open>
) => Promise<Pool> {
  const open: Pool[] = []
  afterEach(async () => {
    for (const pool of open.splice(0)) await pool.close()
  })
  return async (...args) => {
    const pool = await Pool.open(...args)
    open.push(pool)
    return pool
  }
}

interface FailedFault {
  how: 'refuse' | 'work, then fail'
  status: number
  code: string
  message: string
}

/** A broadcast that no node took, or whose answer was lost. */
export const broadcastFailed = (
  how: FailedFault['how'] = 'refuse',
  code = 'BROADCAST_FAILED'
): FailedFault => ({ how, status: 502, code, message: 'No node answered' })

/** What something was refused with. */
export async function codeOf(work: Promise<unknown>): Promise<string> {
  try {
    await work
  } catch (error: any) {
    return String(error.code ?? error)
  }
  return 'done'
}
