// Real money for a scenario: `ctx.fund`, `ctx.lease`, `ctx.release` and
// `ctx.oneRunKey`, what happens as the scenario ends, and the way home of the
// folders that a command leaves in the escrow.
//
//   - No money is asked for before the key it goes to is in the escrow and was
//     read back: every payment goes through `addKey` (escrow.ts) first, and is
//     noted as asked before it is asked. The one exception is a lease's top-up:
//     that wallet's key is the pool's own, and the pool takes the wallet back by
//     itself, so it is never escrowed here.
//   - All of it is in one account of the scenario's own, by that account's CLI
//     session, whatever the scenario signs in to later.
//   - As the scenario ends, `endScenario` reads what its wallets sent and
//     swapped (fundTxs.ts says what that means) and begins the return of each
//     lease. It waits for no chain. What it cannot read or explain holds the
//     keys, and it says so. The reads never wait for the escrow: a key that they
//     find goes there beside them, and has to be there before the end is over.
//   - A wallet whose engine has not synced is not known: nobody can say what is
//     or is not in it. So a lease is handed over only once its wallet has
//     synced, and one that has not at the end counts as not read.
//   - `wayHome` starts only once a result is final and its files were searched,
//     with no phone and no stack held. A process that ends during it leaves
//     folders that `escrow sweep` finishes.

import { randomUUID } from 'node:crypto'

import {
  asArray,
  asEither,
  asMaybe,
  asNull,
  asNumber,
  asObject,
  asString,
  type Cleaner
} from 'cleaners'

import { errorMessage } from '../../src/util/errorMessage'
import type { FreshAccount, FundedKey, ScenarioFunds } from '../core/context'
import { BlockedError, HarnessError } from '../core/result'
import { pluginIdOf } from '../core/worlds'
import { PEER_POLL_MS, PEER_RELOGIN_PAUSE_MS } from '../rigs/edgeCli'
import { asAddressesAnswer } from '../rigs/peerWallets'
import { POOL_CURRENCIES, type PoolCurrency } from './currencies'
import { type CliSession, cliStep } from './edgeCli'
import { Blocked, HarnessFault, statusOf } from './errors'
import type { EscrowFolder, FundNote } from './escrow'
import type { FundsAccess } from './fundsAccess'
import {
  asWalletTx,
  hasFile,
  isInBlock,
  meaningOf,
  type OddTx,
  plainAddress,
  type TxMeaning,
  type WalletTx
} from './fundTxs'
import {
  type After,
  type GoOn,
  labelOf,
  PoolBlocked,
  type PoolBudget,
  PoolFault,
  type PoolRun,
  realAfter
} from './pool'
import { rememberRunKey } from './redact'
import {
  FOLDERS_AT_ONCE,
  heldUntil,
  Places,
  type Settled,
  settleFolders,
  unfitOf
} from './settle'
import { makeWif } from './wif'

const SECONDS = 1000
const MINUTES = 60 * SECONDS

/** How long the reads of an ended scenario's wallets may take. */
export const READ_MS = 3 * MINUTES
/** How much of that the wallets get to sync. What follows needs the rest. */
const READ_SYNC_MS = 2 * MINUTES
/** How long new sign-ins are tried for what the phone saved. */
export const SIGN_IN_MS = 2 * MINUTES
/** How much of that the wallets get to sync. No try begins that it ends first. */
const SIGN_IN_SYNC_MS = 100 * SECONDS
/**
 * How long a key that the end found may have a new write begun: for so long after
 * the last look, and at least for so long after the end began. Then the pause
 * before a new one. The write under way is waited for, which ends by the limits
 * of the escrow's client. So with a Space that never answers the whole end takes
 * 11 minutes at most, the reads and the last note included: the last look is over
 * after 5, and a quick end takes less.
 */
const KEYS_MS = 2 * MINUTES
const KEYS_LEAST_MS = 4 * MINUTES
const KEY_PAUSE_MS = 5 * SECONDS
/** How long a leased wallet may take to sync before the spec gets it. */
export const LEASE_SYNC_MS = 5 * MINUTES
/**
 * How long an ended scenario waits for its releases to be written, and a signal
 * for them and for the keys that are on their way into the escrow.
 */
const BEGIN_RELEASE_MS = 10 * SECONDS
/** How long `swept` waits for a block. */
const SWEPT_MS = 25 * MINUTES
/** How long a command waits for its folders to come home. */
export const WAY_HOME_MS = 30 * MINUTES
/**
 * How many leases a command asks back at once, the returns that its scenarios
 * began and that are still open among them. The pool's service takes 64
 * connections, and `recover` and `record` hold up to 12 of them (settle.ts). So
 * this leaves none for a `budget`, which comes on top for a moment: one that the
 * service drops is asked again. Only a service that drops a call's connections
 * for 5 minutes is taken for one that is down.
 */
export const RELEASES_AT_ONCE = 52
const LEASE_MINUTES = 60
/**
 * How far a block's date can be from the real time. A transaction has the date
 * of its block when the peer first saw it in one, so one that was sent just
 * after a lease began can be dated before it.
 */
const BLOCK_DATE_MS = 120 * MINUTES

/** The funds of a lane, which its scenarios share, or of a run of its own. */
export interface LaneFunds extends FundsAccess {
  /** The lane's name; `run` for a scenario outside a lane. */
  lane: string
  /** The currencies that the runner knows and this pool holds. */
  currencies: PoolCurrency[]
}

/** The name in the escrow and the ledger of a scenario outside a lane. */
export const NO_LANE = 'run'

// The check before a build --------------------------------------------------

/**
 * Asks the pool whether it can pay for a run, before anything is built, and
 * answers what its scenarios share. `lane` is given for a lane, which runs once
 * a UTC day on a surface.
 */
export async function openLaneFunds(
  open: () => Promise<FundsAccess>,
  say: (line: string) => void,
  lane?: { name: string; surface: string; releaseCandidate: boolean }
): Promise<LaneFunds> {
  const access = await open()
  let budget: PoolBudget
  try {
    budget = await access.pool.budget()
  } catch (error) {
    // An answer that does not fit is a pool that cannot be used, too:
    if (error instanceof PoolFault) throw new Blocked(error.message)
    throw error
  }
  if (lane != null && !lane.releaseCandidate) {
    const { name, surface } = lane
    const ran = budget.ranToday.some(
      item => item.lane === name && item.surface === surface
    )
    if (ran) {
      throw new Blocked(
        `${name} already ran on ${surface} today (UTC). The return of a lease from the day before counts too. --release-candidate runs it all the same`
      )
    }
  }
  for (const [what, { remaining }] of [
    ['day', budget.day],
    ['month', budget.month]
  ] as const) {
    if (!(remaining > 0)) {
      throw new Blocked(`the fund pool has nothing left to spend this ${what}`)
    }
  }
  if (budget.engine.state !== 'ready') {
    throw new Blocked(`the fund pool's engine is ${budget.engine.state}`)
  }
  for (const { currency, belowFloor } of budget.balances) {
    if (belowFloor === true) {
      say(`funds: the pool's ${currency} is below its floor`)
    }
  }
  const held = new Set(budget.balances.map(({ currency }) => currency))
  return {
    ...access,
    lane: lane?.name ?? NO_LANE,
    currencies: POOL_CURRENCIES.filter(({ currency }) => held.has(currency))
  }
}

/**
 * What run.json notes of a payment that ended in an error. It stays `asked`
 * but when it is certain that nothing moved.
 */
export function failedFundOf(
  error: unknown
): Partial<Pick<FundNote, 'state' | 'id'>> {
  if (!(error instanceof PoolBlocked || error instanceof PoolFault)) return {}
  const { mayHavePaid, id } = error.failure
  return {
    ...(mayHavePaid ? {} : { state: 'refused' }),
    ...(id == null ? {} : { id })
  }
}

// One scenario ---------------------------------------------------------------

const asPeerWallets = asObject({
  currencyWallets: asArray(
    asObject({
      walletId: asString,
      name: asEither(asString, asNull),
      type: asString,
      // Core shows 0 for an engine that has reported nothing, or never does.
      // What is no ratio counts as that, too:
      syncStatus: asMaybe(asObject({ totalRatio: asNumber }), () => ({
        totalRatio: 0
      }))
    })
  ),
  unloadedWallets: asArray(
    asObject({ walletId: asString, walletType: asString })
  )
})
type PeerWallets = ReturnType<typeof asPeerWallets>
type PeerWallet = PeerWallets['currencyWallets'][number]

/** Whether the peer shows all that the chain has of a wallet. */
const isSynced = ({ syncStatus }: PeerWallet): boolean =>
  syncStatus.totalRatio >= 1

/** What `create-currency-wallet` and `get-raw-private-key` answer. */
export const asMadeWallet = asObject({ walletId: asString })
export const asRawKeys = asObject((value: unknown) => value)
const asSession = asObject({ sessionId: asString })
const asTxs = asObject({ transactions: asArray(asWalletTx) })
const asTxCount = asObject({ numTransactions: asNumber })
const asBalances = asObject({
  balances: asArray(asObject({ nativeAmount: asString }))
})
const asNothing = asObject({})

/** An escrowed or a leased wallet, all of whose transactions are read. */
interface Watched {
  walletId: string
  walletType: string
  pluginId: string
  /** The number of its key, for an escrowed one, once the key is there. */
  key?: number
  lease?: Lease
}

interface Lease {
  leaseId: string
  /**
   * From when to when its transactions are this scenario's, in ms. It ends with
   * the lease: the pool takes the wallet back then, and lends it on. Until the
   * spec has the wallet it is no time at all.
   */
  from: number
  until: number
  /** The txids that the wallet had before the spec got it. */
  before: Set<string>
  /** `beginReturns` asked for its return, which `ctx.release` does not note. */
  isBegun: boolean
  /** The pool said that it is home. */
  isBack: boolean
}

/** A transaction of a watched wallet. */
interface ShownTx {
  tx: WalletTx
  /** It is a leased wallet's, and may be another holder's. */
  isUnclear: boolean
}

export interface ScenarioFundsDeps {
  /** The scenario's CLI session. */
  cli: Pick<CliSession, 'run' | 'withholdAnswers'>
  funds: LaneFunds
  runId: string
  /** `<spec id>#<scenario>`. */
  scenario: string
  surface: string
  say: (line: string) => void
  now: () => Date
  sleep: (ms: number) => Promise<void>
  /** A timer by default. */
  after?: After
  random?: (size: number) => Uint8Array
}

export interface RunnerFunds {
  /** What `ctx` calls. */
  live: ScenarioFunds
  /** Told of each fresh account of the scenario's (`FreshAccountDeps`). */
  onAccount: (account: FreshAccount, isShared: boolean) => void
  /**
   * Nobody waits for the scenario any more: it is over, or a signal ended the
   * run. From here on nothing new is asked of the pool, and no question is asked
   * again. What the pool was asked before can still be answered: a payment is
   * noted, and a lease is given back at once.
   */
  stop: () => void
  /**
   * Reads what the scenario did with its money, once its outcome is known and
   * before its CLI session closes, and begins the return of its leases. Its
   * wallets count as read only when its own code can do nothing more, which
   * `isCodeOver` says. Never throws: `fault` says what went wrong.
   */
  endScenario: (passed: boolean, isCodeOver?: boolean) => Promise<void>
  /**
   * Begins the return of each lease that is out, once, and waits for it for a
   * short time, and as long for the keys that the end found and that are on their
   * way into the escrow. For a signal, after which nothing else is done.
   */
  beginReturns: () => Promise<void>
  /** Why a scenario that took funds is a harness error; or nothing. */
  fault: () => string | undefined
  /** Its folder in the escrow, once it has one. */
  folder: () => string | undefined
  /** What its funds cost so far, in USD. */
  costUsd: () => number
}

/** A sum in USD, without what adding up fractions leaves behind. */
export const usdOf = (costs: Iterable<number>): number => {
  let sum = 0
  for (const cost of costs) sum += cost
  return Number(sum.toFixed(9))
}

/**
 * Runs work for a limited time. Work that is late is waited for no longer, and
 * its next step finds that it may not go on.
 */
async function within(
  after: After,
  ms: number,
  work: (goOn: GoOn) => Promise<unknown>
): Promise<{ isLate: boolean; error?: unknown }> {
  let isLate = false
  const goOn: GoOn = () => {
    if (isLate) throw new HarnessFault('its time is over')
  }
  return await new Promise(resolve => {
    const cancel = after(ms, () => {
      isLate = true
      resolve({ isLate })
    })
    work(goOn).then(
      () => {
        cancel()
        resolve({ isLate: false })
      },
      (error: unknown) => {
        cancel()
        resolve({ isLate: false, error })
      }
    )
  })
}

/** The error a spec sees: core knows only its own class as blocked. */
async function forSpec<T>(work: Promise<T>): Promise<T> {
  try {
    return await work
  } catch (error) {
    if (!(error instanceof BlockedError) && statusOf(error) === 'blocked') {
      throw new BlockedError(errorMessage(error))
    }
    throw error
  }
}

const typesText = (types: string[]): string =>
  [...new Set(types)].sort().join(', ')

/** The funds of one scenario. */
export function makeScenarioFunds(deps: ScenarioFundsDeps): RunnerFunds {
  const { cli, funds, runId, scenario, surface, say, now, sleep } = deps
  const { after = realAfter, random } = deps
  const { pool, escrow, lane } = funds
  const run: PoolRun = {
    runId,
    lane,
    scenario: labelOf(scenario),
    surface
  }
  const poolTypes = new Set(funds.currencies.map(item => item.walletType))

  let latest: { account: FreshAccount; isShared: boolean } | undefined
  /** The one account, from the first call on, and its session. */
  let account: FreshAccount | undefined
  let sessionId = ''
  let folder: EscrowFolder | undefined
  /** The spec's calls are over, and what has no answer then is a fault. */
  let isStopped = false
  const abandoned: Array<{ what: string; by: string }> = []
  /** Its wallets are being read, so its folder takes no more notes of calls. */
  let isOver = false
  /** `endScenario` came to its end. */
  let isEnded = false
  /** The spec's own code still ran as the wallets were read. */
  let isRunning = false
  /** The account's wallets, as the peer last listed them for the end. */
  let listed: PeerWallets | undefined
  /**
   * The first session's list was gone through within its time, also when a step
   * for one of the wallets failed. That holds no key by itself. For a wallet of
   * the pool's types that came late it is a fault, and for one of another type it
   * is none: that one is in `unseen`.
   */
  let isListed = false
  /**
   * The look at a new session's list is not done; it failed to the end of its
   * time; and that of a new session was done once.
   */
  let isLookOpen = false
  let isLookBroken = false
  let hasLookedAnew = false
  /** Every wallet that the first session listed, of any type, loaded or not. */
  const firstIds = new Set<string>()
  /** The wallets of other types that a session could look at. */
  const lookedIds = new Set<string>()
  const faults = new Set<string>()
  /** What got money with no key in the escrow, by the wallet. */
  const strays = new Map<string, { why: string; ifKept: string }>()
  /** The writers of the keys that the end found, and why one is not there. */
  const writers: Array<Promise<void>> = []
  const keyErrors = new Map<string, string>()
  /** No writer begins a write after this. */
  let writeUntil = Infinity

  const watched = new Map<string, Watched>()
  const leases: Lease[] = []
  /** The wallet that `ctx.fund` made, by its chain. */
  const ownWallets = new Map<string, string>()
  const oneRunKeys = new Map<string, number>()
  /** The leases, by the key that each came with. */
  const leaseTexts = new Map<string, Watched>()
  const costs = new Map<string, number>()
  const poolTxids = new Set<string>()
  /** What the spec asked the pool for and has no answer to yet. */
  const unanswered = new Set<{ what: string; by: string }>()
  const addresses = new Set<string>()
  /** What the peer showed, by the wallet and the currency, and then the txid. */
  const shown = new Map<string, Map<string, ShownTx>>()
  /** The watched wallets that were read whole once. */
  const readIds = new Set<string>()

  const checkNotOver: GoOn = () => {
    if (isStopped) throw new HarnessError('Funds: the scenario has ended')
  }
  const refuse = (why: string): HarnessError =>
    new HarnessError(`Funds: ${why}`)

  // The peer. No error quotes what it answered.

  const cleanAnswer = <T>(
    [command]: string[],
    answer: unknown,
    clean: Cleaner<T>
  ): T => {
    try {
      return clean(answer)
    } catch {
      throw new HarnessFault(
        `${command} answered in another form than expected`
      )
    }
  }
  const step = async <T>(
    goOn: GoOn,
    args: string[],
    clean: Cleaner<T>,
    env: Record<string, string> = {}
  ): Promise<T> => {
    goOn()
    const answer = await cliStep(cli, args, {
      EDGE_CLI_SESSION: sessionId,
      ...env
    })
    goOn()
    return cleanAnswer(args, answer, clean)
  }
  const walletFlag = (walletId: string): string => `--wallet-id=${walletId}`

  const listWallets = async (goOn: GoOn): Promise<PeerWallets> => {
    await step(goOn, ['sync'], asNothing)
    // One that a sync just brought is still loading:
    await step(goOn, ['wait-for-all-wallets'], asNothing)
    return await showWallets(goOn)
  }
  /** The wallets as they are, and how far each has synced. */
  const showWallets = async (goOn: GoOn): Promise<PeerWallets> =>
    await step(goOn, ['currency-wallets'], asPeerWallets)

  /** Lists a wallet for one currency; a leased one with no older history. */
  const listTxs = async (
    goOn: GoOn,
    walletId: string,
    { tokenId }: PoolCurrency
  ): Promise<WalletTx[]> => {
    const lease = watched.get(walletId)?.lease
    const { transactions } = await step(
      goOn,
      [
        'get-transactions',
        walletFlag(walletId),
        ...(tokenId == null ? [] : [`--token-id=${tokenId}`]),
        ...(lease == null
          ? []
          : [
              `--start-date=${new Date(
                lease.from - BLOCK_DATE_MS
              ).toISOString()}`
            ]),
        '--limit=0',
        '--spam-threshold=0'
      ],
      asTxs
    )
    return transactions
  }

  /** Reads a wallet for one currency, and answers the txids it showed. */
  const readTxs = async (
    goOn: GoOn,
    { walletId, lease }: Watched,
    row: PoolCurrency
  ): Promise<Set<string>> => {
    const transactions = await listTxs(goOn, walletId, row)
    const at = `${walletId} ${row.currency}`
    const rows = shown.get(at) ?? new Map<string, ShownTx>()
    for (const tx of transactions) {
      const whose = lease == null ? 'ours' : holderOf(tx, lease)
      const old = rows.get(tx.txid)
      if (whose === 'other' && old == null) continue
      // What was ours once stays so, whatever date its block then has:
      const isOurs = whose === 'ours' || old?.isUnclear === false
      rows.set(tx.txid, { tx, isUnclear: !isOurs })
    }
    shown.set(at, rows)
    return new Set(transactions.map(({ txid }) => txid))
  }
  /**
   * Whose a transaction of a leased wallet is. The wallet had other holders,
   * and may have the next one already. What nobody can tell is `unclear`: it
   * holds the keys, and the ledger never gets it.
   */
  const holderOf = (
    tx: WalletTx,
    { from, until, before, isBack }: Lease
  ): 'ours' | 'unclear' | 'other' => {
    // The wallet is new in this account, so a phone's file in it is of this
    // scenario's phone, whatever date a block gave the transaction:
    if (hasFile(tx)) return 'ours'
    if (before.has(tx.txid)) return 'other'
    const date = tx.date * 1000
    if (date >= from && date <= until) return 'ours'
    if (tx.blockHeight <= 0 && !isBack && now().getTime() <= until) {
      return 'ours'
    }
    const isNear = date >= from - BLOCK_DATE_MS && date <= until + BLOCK_DATE_MS
    return isNear ? 'unclear' : 'other'
  }

  const isSyncedNow = (walletId: string): boolean =>
    listed?.currencyWallets.some(
      wallet => wallet.walletId === walletId && isSynced(wallet)
    ) === true

  /**
   * Reads all that the peer shows of a wallet. That is the whole of it only when
   * it had synced by the last list. What one that has not shows is taken too,
   * since a swap in it can name a wallet whose key is not in the escrow.
   */
  const readWallet = async (
    goOn: GoOn,
    wallet: Watched
  ): Promise<Set<string>> => {
    const { walletId, pluginId } = wallet
    const txids = new Set<string>()
    for (const currency of POOL_CURRENCIES) {
      if (currency.pluginId !== pluginId) continue
      for (const txid of await readTxs(goOn, wallet, currency)) txids.add(txid)
    }
    // Its receive address changes on some chains once one was paid:
    const { addresses: receive } = await step(
      goOn,
      ['get-addresses', walletFlag(walletId)],
      asAddressesAnswer
    )
    for (const { publicAddress } of receive) {
      addresses.add(plainAddress(publicAddress))
    }
    if (isSyncedNow(walletId)) readIds.add(walletId)
    return txids
  }

  // The escrow.

  const open = async (): Promise<EscrowFolder> => {
    checkNotOver()
    if (account == null) {
      if (latest == null || latest.isShared) {
        throw refuse(
          "they go only into an account of the scenario's own: await ctx.freshAccount() first, without shared: true"
        )
      }
      // The first of these calls fixes it:
      account = latest.account
      sessionId = account.sessionId
    }
    // From here on its wallets' transactions and keys are real:
    cli.withholdAnswers()
    if (folder != null) return folder
    const opened = await escrow
      .open({ runId, lane, scenario, surface }, now())
      .catch((error: unknown) => {
        if (statusOf(error) !== 'failed') throw error
        throw new Blocked(`the escrow opens no folder: ${errorMessage(error)}`)
      })
    // The scenario ended meanwhile without it, and it has no key:
    if (isStopped) await opened.finish(now())
    checkNotOver()
    folder = opened
    return folder
  }

  /**
   * Puts a wallet's key in the escrow. With `isBeside`, as the scenario ends,
   * this takes the key from the session at hand, and a writer puts it there
   * beside all else. Only `endWith` waits for that, after the last look.
   */
  const escrowWallet = async (
    goOn: GoOn,
    { walletId, name, type }: PeerWallet,
    isBeside = false
  ): Promise<void> => {
    const raw = await step(
      goOn,
      ['get-raw-private-key', walletFlag(walletId)],
      asRawKeys
    )
    // One whose import did not answer. The pool has its key, and lends it on:
    const leased = Object.values(raw)
      .map(value => leaseTexts.get(String(value)))
      .find(item => item != null)
    if (leased != null) {
      watched.set(walletId, { ...leased, walletId })
      return
    }
    const pluginId = pluginIdOf(type)
    const found: Watched = { walletId, walletType: type, pluginId }
    const addKey = async (): Promise<void> => {
      const { n } = await folder!.addKey(
        { name: name ?? '', walletType: type, kind: 'wallet' },
        raw
      )
      found.key = n
    }
    if (isBeside) writers.push(writeKey(found, addKey))
    else await addKey()
    watched.set(walletId, found)
  }

  /** Tries until the key is there, or the time for it is over. Never throws. */
  const writeKey = async (
    { walletId, walletType }: Watched,
    addKey: () => Promise<void>
  ): Promise<void> => {
    for (;;) {
      try {
        await addKey()
        return
      } catch (error) {
        const why = errorMessage(error)
        // Once, and not at every try:
        if (keyErrors.get(walletId) !== why) say(`funds: ${walletType}: ${why}`)
        keyErrors.set(walletId, why)
      }
      if (now().getTime() + KEY_PAUSE_MS > writeUntil) return
      await sleep(KEY_PAUSE_MS)
    }
  }

  /** The active wallets of the pool's types that are not escrowed. */
  const notEscrowed = ({ currencyWallets }: PeerWallets): PeerWallet[] =>
    currencyWallets.filter(
      ({ walletId, type }) => poolTypes.has(type) && !watched.has(walletId)
    )
  /** The types of the pool's that are active, not escrowed and not loaded. */
  const notLoaded = ({ unloadedWallets }: PeerWallets): string[] =>
    unloadedWallets
      .filter(
        ({ walletId, walletType }) =>
          poolTypes.has(walletType) && !watched.has(walletId)
      )
      .map(({ walletType }) => walletType)

  /** What every payment and every lease waits for. */
  const escrowAll = async (): Promise<void> => {
    const list = await listWallets(checkNotOver)
    // The first that fails stops the call, before any money is asked for:
    for (const wallet of notEscrowed(list)) {
      await escrowWallet(checkNotOver, wallet)
    }
    const missing = notLoaded(list)
    if (missing.length > 0) {
      throw new Blocked(
        `the peer has not loaded each wallet of the account, so its key is not in the escrow: ${typesText(
          missing
        )}`
      )
    }
  }

  let last: Promise<unknown> = Promise.resolve()
  /** One after the other: each changes the account and the folder. */
  const inTurn = async <T>(work: () => Promise<T>): Promise<T> => {
    const turn = last.then(work)
    last = turn.catch(() => {})
    return await turn
  }

  const currencyNamed = (name: string): PoolCurrency => {
    const found = funds.currencies.find(({ currency }) => currency === name)
    if (found == null) throw new Blocked(`the fund pool holds no ${name}`)
    return found
  }
  const checkAmount = (amount: string): void => {
    if (!/^[1-9]\d*$/.test(amount)) {
      throw refuse('an amount is a whole number above 0, as text')
    }
  }
  const enableToken = async (
    walletId: string,
    { tokenId }: PoolCurrency
  ): Promise<void> => {
    if (tokenId == null) return
    await step(
      checkNotOver,
      ['change-enabled-token-ids', walletFlag(walletId), `--add=${tokenId}`],
      asNothing
    )
  }

  // The four functions.

  /** Escrows, and notes the payment. Money is asked for only after this. */
  const prepare = async (
    row: PoolCurrency,
    nativeAmount: string,
    to?: { walletId: string } | FundedKey
  ): Promise<{ requestId: string; address: string; walletId?: string }> => {
    const folder = await open()
    const { currency, pluginId, walletType } = row
    const wif = to != null && 'wif' in to ? to : undefined
    let walletId: string | undefined
    if (to == null) {
      walletId = ownWallets.get(pluginId)
      if (walletId == null) {
        const made = await step(
          checkNotOver,
          [
            'create-currency-wallet',
            `--wallet-type=${walletType}`,
            '--name=Funded'
          ],
          asMadeWallet
        )
        walletId = made.walletId
        ownWallets.set(pluginId, walletId)
      }
    } else if (!('wif' in to)) {
      walletId = to.walletId
    }
    await escrowAll()

    let key: number | undefined
    let address: string
    if (wif != null) {
      key = oneRunKeys.get(wif.wif)
      address = wif.address
      const noted = folder.run.keys.find(({ n }) => n === key)
      if (noted == null || noted.address !== address) {
        throw refuse('a key to fund is one of this ctx.oneRunKey')
      }
      if (noted.walletType !== walletType || row.tokenId != null) {
        throw refuse(`a ${noted.walletType} key takes no ${currency}`)
      }
      const isPaid = folder.run.funds.some(
        item => item.key === key && item.state !== 'refused'
      )
      if (isPaid) {
        throw refuse(
          'a one-run key takes one payment: nobody could tell whether another one is still on its way'
        )
      }
    } else {
      const wallet = watched.get(walletId ?? '')
      if (wallet?.key == null) {
        throw refuse(
          "it pays only an active wallet of the account's own, and no leased one"
        )
      }
      if (wallet.walletType !== walletType) {
        throw refuse(`a ${wallet.walletType} wallet takes no ${currency}`)
      }
      key = wallet.key
      await enableToken(wallet.walletId, row)
      const answer = await step(
        checkNotOver,
        ['get-addresses', walletFlag(wallet.walletId)],
        asAddressesAnswer
      )
      address = answer.addresses[0]?.publicAddress ?? ''
      if (address === '') {
        throw new HarnessFault(
          `get-addresses answered no ${walletType} address`
        )
      }
      addresses.add(plainAddress(address))
    }
    if (key == null || !folder.keys.some(({ n }) => n === key)) {
      throw new HarnessFault('the key to fund is not in the escrow')
    }
    const requestId = randomUUID()
    const n = key
    try {
      await folder.note(run => {
        run.funds.push({
          requestId,
          key: n,
          currency,
          nativeAmount,
          state: 'asked'
        })
      })
      checkNotOver()
    } catch (error) {
      // Nobody asks for it now, so the key can take another payment. This note
      // may fail as well, and is then in the next one that does not:
      if (!isEnded) {
        await folder
          .note(run => {
            const fund = run.funds.find(item => item.requestId === requestId)
            if (fund != null) fund.state = 'refused'
          })
          .catch(() => {})
      }
      throw error
    }
    return { requestId, address, walletId }
  }

  const noteFund = async (
    requestId: string,
    change: Partial<Pick<FundNote, 'state' | 'id' | 'txid'>>
  ): Promise<void> => {
    // The folder may be on its way home already. It stays `asked` then, which
    // keeps the key for longer:
    if (isOver) return
    await folder!.note(run => {
      const fund = run.funds.find(item => item.requestId === requestId)
      if (fund != null) Object.assign(fund, change)
    })
  }

  /** Names a call of the spec's for as long as it has no answer. */
  const named = async <T>(
    what: string,
    by: string,
    work: () => Promise<T>
  ): Promise<T> => {
    const call = { what, by }
    unanswered.add(call)
    try {
      return await work()
    } finally {
      unanswered.delete(call)
    }
  }

  const pay: ScenarioFunds['fund'] = async (currency, nativeAmount, to) => {
    const row = currencyNamed(currency)
    if (row.hasReserve) {
      throw refuse(
        `a new ${row.pluginId} account strands a reserve: take one with ctx.lease`
      )
    }
    checkAmount(nativeAmount)
    const { requestId, address, walletId } = await inTurn(
      async () => await prepare(row, nativeAmount, to)
    )
    const paid = await pool
      .fund(
        { ...run, requestId, currency, address, nativeAmount },
        checkNotOver
      )
      .catch(async (error: unknown) => {
        // The pool's own error is what the spec gets, whatever becomes of the
        // note:
        await noteFund(requestId, failedFundOf(error)).catch(
          (noteError: unknown) => {
            say(`funds: ${errorMessage(noteError)}`)
          }
        )
        throw error
      })
    costs.set(paid.txid, paid.feeUsd)
    poolTxids.add(paid.txid)
    await noteFund(requestId, { state: 'paid', id: paid.id, txid: paid.txid })
    return {
      ...(walletId == null ? {} : { walletId }),
      address,
      txid: paid.txid
    }
  }

  const borrow: ScenarioFunds['lease'] = async (chain, topUp) => {
    const own = funds.currencies.filter(({ pluginId }) => pluginId === chain)
    if (own.length === 0) throw new Blocked(`the fund pool holds no ${chain}`)
    const topped = topUp == null ? undefined : currencyNamed(topUp.currency)
    if (topped != null && topped.pluginId !== chain) {
      throw refuse(`${topped.currency} is no currency of ${chain}`)
    }
    if (topUp != null) checkAmount(topUp.nativeAmount)
    await inTurn(async () => {
      await open()
      await escrowAll()
    })
    const given = await pool.lease(
      {
        ...run,
        requestId: randomUUID(),
        chain,
        ttlMinutes: LEASE_MINUTES,
        ...topUp
      },
      checkNotOver
    )
    const { leaseId, walletType, importText, address, expiresAt } = given
    rememberRunKey(importText)
    if (given.topUp != null) {
      costs.set(given.topUp.txid, given.topUp.feeUsd)
      poolTxids.add(given.topUp.txid)
    }
    const from = now().getTime()
    const taken: Lease = {
      leaseId,
      from,
      until: from,
      before: new Set(),
      isBegun: false,
      isBack: false
    }
    leases.push(taken)
    if (isStopped) {
      // So that the way home asks for it, too, if this one is not heard. Beside
      // it, since the process may end before a slow Space has the note:
      const noted = isOver
        ? undefined
        : folder!
            .note(run => {
              run.leases.push({ leaseId, chain })
            })
            .catch((error: unknown) => {
              say(`funds: ${errorMessage(error)}`)
            })
      // This one alone: what was done in the others may not be read yet.
      await Promise.all([noted, beginReturnOf([taken])])
      checkNotOver()
    }
    const wallet = { walletType, pluginId: chain, lease: taken }
    leaseTexts.set(importText, { ...wallet, walletId: '' })
    return await inTurn(async () => {
      const folder = await open()
      await folder.note(run => {
        run.leases.push({ leaseId, chain })
      })
      const { walletId } = await step(
        checkNotOver,
        [
          'create-currency-wallet',
          `--wallet-type=${walletType}`,
          '--name=Leased',
          '--import-text=@env'
        ],
        asMadeWallet,
        { EDGE_CLI_IMPORT_TEXT: importText }
      )
      watched.set(walletId, { ...wallet, walletId })
      addresses.add(plainAddress(address))
      if (topped != null) await enableToken(walletId, topped)
      // One that does not sync is never handed over, which blocks the run, and
      // it goes back as the scenario ends. It is still read then, and nothing in
      // it counts as the scenario's but what a phone's file says. Any other
      // transaction near the lease holds the keys:
      await waitForSync(walletId, chain)
      // The spec does not have the wallet yet, so none of these is its own:
      for (const row of POOL_CURRENCIES) {
        if (row.pluginId !== chain) continue
        for (const { txid } of await listTxs(checkNotOver, walletId, row)) {
          taken.before.add(txid)
        }
      }
      const until = Date.parse(expiresAt)
      // With no date to go by, all that comes after the lease is ours:
      if (!taken.isBack) taken.until = Number.isNaN(until) ? Infinity : until
      return { walletId, address }
    })
  }

  const release: ScenarioFunds['release'] = async () => {
    await inTurn(open)
    const giveBack = async (item: Lease): Promise<void> => {
      const { leaseId } = item
      const chain = folder!.run.leases.find(
        noted => noted.leaseId === leaseId
      )?.chain
      const more = funds.currencies.filter(({ pluginId }) => pluginId === chain)
      const returned = await pool.release(leaseId, Math.max(1, more.length))
      for (const { txid } of returned) poolTxids.add(txid)
      item.isBack = true
      item.until = Math.min(item.until, now().getTime())
      // The way home asks for it again then, and counts what it cost:
      if (isOver) return
      for (const { txid, feeUsd } of returned) costs.set(txid, feeUsd)
      await folder!.note(run => {
        const noted = run.leases.find(noted => noted.leaseId === leaseId)
        if (noted != null) noted.isBack = true
      })
    }
    // All at once, and one that fails keeps none of the others out:
    const returns = await Promise.allSettled(
      leases.filter(({ isBack }) => !isBack).map(giveBack)
    )
    for (const result of returns) {
      if (result.status === 'rejected') throw result.reason
    }
  }

  /** Waits until the peer shows all that the chain has of a leased wallet. */
  const waitForSync = async (
    walletId: string,
    chain: string
  ): Promise<void> => {
    const deadline = now().getTime() + LEASE_SYNC_MS
    for (;;) {
      const { currencyWallets } = await showWallets(checkNotOver)
      const wallet = currencyWallets.find(item => item.walletId === walletId)
      if (wallet != null && isSynced(wallet)) return
      if (now().getTime() >= deadline) {
        throw new Blocked(
          `the peer did not sync the leased ${chain} wallet in ${
            LEASE_SYNC_MS / MINUTES
          } minutes, so nobody could tell its earlier transactions from the scenario's`
        )
      }
      await sleep(PEER_POLL_MS)
    }
  }

  const waitForSweep = async (
    n: number,
    row: PoolCurrency,
    walletId: string,
    txid: string
  ): Promise<void> => {
    const { pluginId, currency } = row
    if (watched.get(walletId)?.key == null) {
      throw refuse(
        "a sweep goes into a wallet of the account's own, and into no leased one: nobody could tell it from an earlier holder's money"
      )
    }
    const paid = paidTo(n)
    const deadline = now().getTime() + SWEPT_MS
    for (;;) {
      const transactions = await listTxs(checkNotOver, walletId, row)
      const tx = transactions.find(item => item.txid === txid)
      if (tx != null) {
        const isKnown = poolTxids.has(txid)
        if (isKnown || BigInt(tx.nativeAmount) <= BigInt(0)) {
          throw refuse('a sweep brings money in, and is no payment of the pool')
        }
        if (paid == null || BigInt(tx.nativeAmount) >= BigInt(paid)) {
          throw refuse('a sweep brings less than what the key was paid')
        }
        const isOther = folder!.run.keys.some(
          key => key.n !== n && key.sweep?.txid === txid
        )
        if (isOther) {
          throw refuse(
            'that transaction is the sweep of another one-run key already'
          )
        }
        const sweep = { txid, inBlock: isInBlock(tx) }
        const noted = folder!.run.keys.find(key => key.n === n)?.sweep
        if (noted?.txid !== txid || noted.inBlock !== sweep.inBlock) {
          await folder!.note(run => {
            const key = run.keys.find(key => key.n === n)
            if (key != null) key.sweep = sweep
          })
        }
        if (sweep.inBlock) return
      }
      if (now().getTime() >= deadline) {
        throw refuse(
          `no block of ${pluginId} has the sweep of the ${currency} key after ${
            SWEPT_MS / MINUTES
          } minutes`
        )
      }
      await sleep(PEER_POLL_MS)
    }
  }

  const oneRunKey: ScenarioFunds['oneRunKey'] = async currency => {
    const row = currencyNamed(currency)
    const { wif, address } = makeWif(currency, random)
    rememberRunKey(wif)
    const n = await inTurn(async () => {
      const folder = await open()
      const key = await folder.addKey(
        {
          name: 'One-run key',
          walletType: row.walletType,
          kind: 'wif',
          address
        },
        { wif }
      )
      return key.n
    })
    oneRunKeys.set(wif, n)
    return {
      wif,
      address,
      swept: async (walletId, txid) => {
        await forSpec(waitForSweep(n, row, walletId, txid))
      }
    }
  }

  // The end.

  /** What a one-run key was paid, which takes one payment, or nothing. */
  const paidTo = (n: number): string | undefined =>
    folder!.run.funds.find(({ key, state }) => key === n && state !== 'refused')
      ?.nativeAmount

  /** What the transactions read so far mean. */
  const meaning = (): TxMeaning => {
    const { keys, funds: paid } = folder!.run
    const rows = [...watched.values()].flatMap(wallet =>
      POOL_CURRENCIES.filter(item => item.pluginId === wallet.pluginId).map(
        currency => {
          const { walletId, lease } = wallet
          const at = `${walletId} ${currency.currency}`
          const own = [...(shown.get(at)?.values() ?? [])]
          return {
            walletId,
            currency,
            isLeased: lease != null,
            txs: own.map(({ tx }) => tx),
            unclear: new Set(
              own.filter(item => item.isUnclear).map(({ tx }) => tx.txid)
            )
          }
        }
      )
    )
    for (const { txs } of rows) {
      for (const { ourReceiveAddresses } of txs) {
        for (const address of ourReceiveAddresses) {
          addresses.add(plainAddress(address))
        }
      }
    }
    return meaningOf({
      isWhole: isWhole(),
      rows,
      addresses,
      poolTxids,
      currencies: new Set(funds.currencies.map(({ currency }) => currency)),
      unsure: new Set(
        paid
          .filter(({ state, txid }) => state === 'asked' && txid == null)
          .map(({ currency }) => currency)
      ),
      keys: keys.flatMap(({ n, kind, walletType, sweep }) => {
        const amount = paidTo(n)
        const coin = POOL_CURRENCIES.find(
          item => item.walletType === walletType && item.tokenId == null
        )
        return kind !== 'wif' || amount == null || coin == null
          ? []
          : [{ n, currency: coin.currency, paid: amount, sweep }]
      })
    })
  }

  /** The wallets that were escrowed only as the scenario ended. */
  const late = new Map<string, PeerWallet>()
  const unseen = new Map<string, string>()
  let otherTypes: string[] = []
  let endedAt: string | undefined

  /** The types of the listed wallets whose key should be in the escrow. */
  const missingTypes = (): string[] =>
    listed == null
      ? []
      : [...notLoaded(listed), ...notEscrowed(listed).map(({ type }) => type)]
  /** The types of the wallets that are not read. */
  const unreadTypes = (): string[] => [
    ...new Set([
      ...missingTypes(),
      ...[...watched.values()]
        .filter(
          ({ walletId, pluginId }) =>
            !readIds.has(walletId) &&
            POOL_CURRENCIES.some(item => item.pluginId === pluginId)
        )
        .map(({ walletType }) => walletType)
    ])
  ]
  /** Whether all that the scenario's wallets did is known. */
  const isWhole = (): boolean =>
    isListed && !isRunning && unreadTypes().length === 0

  /**
   * The types of the other wallets that only the new session at hand lists, and
   * that no session could look at.
   */
  const unknownTypes = (): string[] => {
    if (listed == null || !isListed) return []
    const { currencyWallets, unloadedWallets } = listed
    const others = [
      ...currencyWallets,
      ...unloadedWallets.map(({ walletId, walletType }) => ({
        walletId,
        type: walletType
      }))
    ].filter(
      ({ walletId, type }) =>
        !poolTypes.has(type) &&
        !watched.has(walletId) &&
        !firstIds.has(walletId) &&
        !lookedIds.has(walletId) &&
        !strays.has(walletId)
    )
    return [...new Set(others.map(({ type }) => type))]
  }

  /** The wallets that the end found and whose key is not known to be there. */
  const withoutKey = (): Watched[] =>
    [...watched.values()].filter(
      ({ key, lease }) => key == null && lease == null
    )
  const noKeyText = (walletId: string): string => {
    const why = keyErrors.get(walletId)
    return `its key is not known to be in the escrow${
      why == null ? '' : `: ${why}`
    }`
  }

  /** Why the scenario is a harness error, but for wallets that are not read. */
  const faultsNow = (): string[] => [
    ...faults,
    ...[...strays].map(([walletId, { why, ifKept }]) =>
      watched.get(walletId)?.key != null
        ? `${why}${ifKept}`
        : `${why}: ${noKeyText(walletId)}`
    ),
    ...withoutKey()
      .filter(({ walletId }) => !strays.has(walletId))
      .map(
        ({ walletId, walletType }) =>
          `a ${walletType} wallet came late: ${noKeyText(walletId)}`
      ),
    ...(isLookBroken || (isLookOpen && !hasLookedAnew)
      ? [
          "a new sign-in did not go through the account's wallets to their end: nobody knows whether one that is not in the escrow got money"
        ]
      : []),
    ...unknownTypes().map(
      type =>
        `a ${type} wallet that only a new sign-in lists could not be looked at: nobody knows whether it got money`
    ),
    // Whatever ended the look for such wallets, and when:
    ...meaning()
      .payouts.filter(
        ({ walletId }) => !watched.has(walletId) && !strays.has(walletId)
      )
      .map(
        ({ pluginId }) =>
          `a swap pays a wallet:${pluginId} wallet whose key is not in the escrow`
      )
  ]

  const isUsed = async (goOn: GoOn, walletId: string): Promise<boolean> => {
    const { numTransactions } = await step(
      goOn,
      ['get-num-transactions', walletFlag(walletId)],
      asTxCount
    )
    if (numTransactions > 0) return true
    const { balances } = await step(
      goOn,
      ['balance-map', walletFlag(walletId)],
      asBalances
    )
    return balances.some(({ nativeAmount }) => /[1-9]/.test(nativeAmount))
  }

  /** What a new session is for: the txids to see anew, by their wallet. */
  type Wanted = Map<string, string[]>
  type IsDue = (wallet: PeerWallet) => boolean

  /**
   * Goes through the list of the account's wallets, for the first session and
   * for each new one: puts the keys that came late in the escrow, reads, and
   * looks for money with no key there.
   *
   *   - What fails for one wallet holds up no other, and is tried again, as long
   *     as `until` is not over, and once more after that. What failed to the end
   *     is thrown then, the first of it, when it was the read of a key or the
   *     look at a wallet of the pool's types.
   *   - It never waits for the Space. A wallet whose key is on its way there is
   *     as one whose key is there: `endWith` judges that.
   *   - So long it also waits for the wallets that it needs and that have not
   *     synced. The first session needs each. A new one needs only those with a
   *     file to come, those that a swap pays, and those that nobody knows yet: an
   *     earlier session read or looked at the others. But while a file is missing,
   *     the last one goes on until it has looked at each wallet of another type,
   *     or `until` is over, and looks again at those that it saw empty: what the
   *     file does not tell may pay one.
   *   - A new session looks first, so that no wallet it waits for is in the way.
   */
  const goThrough = async (
    goOn: GoOn,
    until: number,
    wanted?: Wanted
  ): Promise<void> => {
    const isAnew = wanted != null
    /** The wallets that this session has read, or looked at, as synced ones. */
    const read = new Set<string>()
    const looked = new Set<string>()
    /** What failed last, by the step and the wallet, and whether it is a fault. */
    const failed = new Map<string, { error: unknown; isFault: boolean }>()
    const attempt = async (
      name: string,
      isFault: boolean,
      type: string,
      work: () => Promise<void>
    ): Promise<boolean> => {
      try {
        await work()
        failed.delete(name)
        return true
      } catch (error) {
        goOn()
        const why = errorMessage(error)
        const old = failed.get(name)
        // Once, and not every few seconds:
        if (old == null || errorMessage(old.error) !== why) {
          say(`funds: ${type}: ${why}`)
        }
        failed.set(name, { error, isFault })
        return false
      }
    }
    /** Whether it is a new one, with a file missing and no time for another. */
    const isLastSession = (): boolean =>
      isAnew && withoutFile().length > 0 && !hasNextSession(until)
    const needsRead = (walletId: string): boolean =>
      watched.has(walletId) &&
      !read.has(walletId) &&
      (!isAnew ||
        wanted.has(walletId) ||
        !readIds.has(walletId) ||
        meaning().payouts.some(payout => payout.walletId === walletId))

    const escrowLate = async (): Promise<void> => {
      for (const wallet of notEscrowed(listed!)) {
        const { walletId, type } = wallet
        await attempt(`key ${walletId}`, true, type, async () => {
          await escrowWallet(goOn, wallet, true)
        })
        const found = watched.get(walletId)
        if (found != null && found.lease == null) late.set(walletId, wallet)
      }
    }

    const readDue = async (isDue: IsDue): Promise<void> => {
      // Again, since what one shows can say that a swap pays another:
      for (let isMore = true; isMore; ) {
        isMore = false
        for (const wallet of listed!.currencyWallets) {
          const { walletId, type } = wallet
          if (tried.has(walletId) || !isDue(wallet)) continue
          if (!needsRead(walletId)) continue
          tried.add(walletId)
          isMore = true
          await attempt(`read ${walletId}`, false, type, async () => {
            const txids = await readWallet(goOn, watched.get(walletId)!)
            const hasAll =
              wanted?.get(walletId)?.every(txid => txids.has(txid)) ?? true
            if (isSynced(wallet) && hasAll) read.add(walletId)
          })
        }
      }
    }
    /** The wallets that were read in this pass already. */
    let tried = new Set<string>()

    const look = async (isDue: IsDue): Promise<void> => {
      const { currencyWallets, unloadedWallets } = listed!
      for (const wallet of currencyWallets) {
        const { walletId, type } = wallet
        if (!late.has(walletId) || looked.has(walletId) || !isDue(wallet)) {
          continue
        }
        await attempt(`look ${walletId}`, true, type, async () => {
          if (await isUsed(goOn, walletId)) {
            strays.set(walletId, {
              why: `a ${type} wallet got money before its key was in the escrow`,
              ifKept: '. Its key is there now'
            })
          }
          if (isSynced(wallet)) looked.add(walletId)
        })
      }

      const { payouts } = meaning()
      const looksAgain = isLastSession()
      const others = currencyWallets.filter(({ type }) => !poolTypes.has(type))
      otherTypes = others.map(({ type }) => type)
      for (const wallet of others) {
        const { walletId, type } = wallet
        if (watched.has(walletId)) continue
        const isPaid = payouts.some(payout => payout.walletId === walletId)
        const isDone = looked.has(walletId) && !looksAgain
        if (!isPaid && (isDone || !isDue(wallet))) continue
        let isTouched = isPaid
        const isSeen = await attempt(
          `look ${walletId}`,
          false,
          type,
          async () => {
            isTouched ||= await isUsed(goOn, walletId)
          }
        )
        // Nothing in a wallet that has not synced says nothing of it:
        if (isSeen && (isTouched || isSynced(wallet))) {
          looked.add(walletId)
          lookedIds.add(walletId)
          unseen.delete(walletId)
        } else if (!lookedIds.has(walletId)) {
          unseen.set(walletId, type)
        }
        if (!isTouched) continue
        strays.set(walletId, {
          why: `a ${type} wallet got money, or a swap pays it, and the pool does not hold that type`,
          ifKept: ': a person brings it home, from stuck/'
        })
        const step = `key ${walletId}`
        const isTaken = await attempt(step, false, type, async () => {
          await escrowWallet(goOn, wallet, true)
        })
        if (isTaken) continue
        keyErrors.set(walletId, errorMessage(failed.get(step)?.error))
        looked.delete(walletId)
      }
      for (const { walletId, walletType } of unloadedWallets) {
        if (poolTypes.has(walletType) || lookedIds.has(walletId)) continue
        unseen.set(walletId, walletType)
      }
    }

    const isNeeded = ({ walletId, type }: PeerWallet): boolean =>
      watched.has(walletId)
        ? needsRead(walletId)
        : // One that got money, and whose key could not be had yet:
        strays.has(walletId)
        ? true
        : isAnew
        ? !poolTypes.has(type) &&
          !firstIds.has(walletId) &&
          !lookedIds.has(walletId)
        : !looked.has(walletId)

    let isExtra = false
    for (let isFirst = true; ; isFirst = false) {
      const isLast = now().getTime() >= until
      const mayLook = (wallet: PeerWallet): boolean =>
        isFirst || isLast || isSynced(wallet)
      // What one shows that has not synced is taken at the start, in case the
      // time ends during the wait, and at the end:
      const mayRead = (wallet: PeerWallet): boolean =>
        isLast || (isFirst && !isAnew) || isSynced(wallet)
      tried = new Set()
      if (isAnew) {
        await escrowLate()
        await look(mayLook)
      } else {
        await readDue(mayRead)
        await escrowLate()
      }
      const hasFault = (): boolean =>
        [...failed.values()].some(({ isFault }) => isFault)
      const noteLook = (): void => {
        // Once the time is over, nothing here may be noted any more:
        goOn()
        if (!isAnew) return
        isLookOpen = hasFault()
        hasLookedAnew ||= !isLookOpen
      }
      noteLook()
      await readDue(mayRead)
      // What was read can name a wallet that a swap pays:
      await look(mayLook)
      noteLook()
      const isWaiting = hasFault() || listed!.currencyWallets.some(isNeeded)
      const isUnseen = ({ walletId, type }: PeerWallet): boolean =>
        !poolTypes.has(type) && !watched.has(walletId) && !looked.has(walletId)
      const mayLinger = !isLast && isLastSession()
      if (
        !isWaiting &&
        !(mayLinger && listed!.currencyWallets.some(isUnseen))
      ) {
        break
      }
      if (isLast) {
        // What failed just now has one more try, as what failed before had:
        if (failed.size === 0 || isExtra) break
        isExtra = true
      }
      await sleep(PEER_POLL_MS)
      // A new session has looked at its list by now, and the pass after the last
      // can use the list of the one before it, if that had one:
      const isFault = !isAnew && (!isExtra || failed.has('list'))
      await attempt('list', isFault, 'the list of wallets', async () => {
        listed = await showWallets(goOn)
        if (!isAnew) noteFirst(listed)
      })
    }
    const fault = [...failed.values()].find(({ isFault }) => isFault)
    if (fault != null) throw fault.error
  }

  /** When the new session at hand began. */
  let anewAt = 0
  /** Whether another one has its time after it: as long as this one took. */
  const hasNextSession = (until: number): boolean => {
    const end = now().getTime()
    return end + PEER_RELOGIN_PAUSE_MS + (end - anewAt) < until
  }

  const noteFirst = (list: PeerWallets): void => {
    for (const { walletId } of [
      ...list.currencyWallets,
      ...list.unloadedWallets
    ]) {
      firstIds.add(walletId)
    }
  }

  /** The first session's first list, asked for again as long as there is time. */
  const listFirst = async (goOn: GoOn, until: number): Promise<PeerWallets> => {
    let said = ''
    for (;;) {
      try {
        return await listWallets(goOn)
      } catch (error) {
        goOn()
        if (now().getTime() >= until) throw error
        const why = errorMessage(error)
        if (why !== said) say(`funds: the list of wallets: ${why}`)
        said = why
      }
      await sleep(PEER_POLL_MS)
    }
  }

  /** Reads every wallet, and looks for money with no key in the escrow. */
  const readAll = async (goOn: GoOn, until: number): Promise<void> => {
    // A call of the spec's that a stray error left behind ends first:
    await last
    listed = await listFirst(goOn, until)
    noteFirst(listed)
    let fault: { error: unknown } | undefined
    await goThrough(goOn, until).catch((error: unknown) => {
      goOn()
      fault = { error }
    })
    goOn()
    isListed = true
    if (fault != null) throw fault.error
  }

  /** Puts what is known by now into run.json. With `isOpen` the end is not over. */
  const noteEnd = async (passed: boolean, isOpen = false): Promise<void> => {
    const { entries, sweeps, left } = meaning()
    endedAt ??= now().toISOString()
    const at = endedAt
    await folder!.note(run => {
      run.entries = entries
      for (const [n, sweep] of sweeps) {
        const key = run.keys.find(key => key.n === n)
        if (key != null) key.sweep = sweep
      }
      for (const [walletId, amounts] of left) {
        const n = watched.get(walletId)?.key
        const key = run.keys.find(key => key.n === n)
        if (key != null) key.left = amounts
      }
      if (isWhole() && !isOpen) {
        run.ended = { at, passed: passed && faultsNow().length === 0 }
        run.unread = undefined
      } else {
        // None when only their list, the spec's own code, or the end had no end:
        run.unread = unreadTypes()
        run.ended = undefined
      }
      // Another look may have seen what an earlier one could not:
      run.unseen =
        unseen.size > 0 ? [...new Set(unseen.values())].sort() : undefined
    })
  }

  /**
   * The same for a process that dies. Nobody waits for it, and its error is only
   * said, since the last note has all of it.
   */
  const noteSoon = (passed: boolean, isOpen = false): void => {
    noteEnd(passed, isOpen).catch((error: unknown) => {
      say(`funds: ${errorMessage(error)}`)
    })
  }

  /** The transactions whose file the phone may not have pushed yet. */
  const withoutFile = (): OddTx[] =>
    meaning().odd.filter(({ isFileRead, isHeld }) => isHeld && !isFileRead)

  /**
   * Reads by new sign-ins what the phone saved: a session that has seen a
   * transaction on the network never reads its file
   * (EdgeApp/edge-core-js#759). It goes on until a session has shown each file,
   * with every wallet read. A file that never comes, and a wallet that an
   * earlier session read or looked at and that has not synced again, are no
   * fault. What is one: a wallet that only a new session lists and that nobody
   * could read or look at, a look at a new list that failed, and one that the
   * time cut off with no whole one before it. A session that could not list them
   * at all is like a sign-in that was refused, and is none.
   */
  const signInAnew = async (goOn: GoOn, passed: boolean): Promise<void> => {
    const { username, password } = account!
    const until = now().getTime() + SIGN_IN_SYNC_MS
    let isSignedIn = true
    for (;;) {
      anewAt = now().getTime()
      try {
        const wanted: Wanted = new Map()
        for (const { txid, walletIds } of withoutFile()) {
          for (const walletId of walletIds) {
            wanted.set(walletId, [...(wanted.get(walletId) ?? []), txid])
          }
        }
        if (isSignedIn) {
          // So that the next session finds the file on its disk:
          for (const walletId of wanted.keys()) {
            await step(goOn, ['wallet-sync', walletFlag(walletId)], asNothing)
          }
          await step(goOn, ['logout'], asNothing)
          isSignedIn = false
        }
        goOn()
        const login = ['login-with-password', `--username=${username}`]
        const answer = await cliStep(cli, login, {
          EDGE_CLI_PASSWORD: password
        })
        sessionId = cleanAnswer(login, answer, asSession).sessionId
        isSignedIn = true
        listed = await listWallets(goOn)
        isLookOpen = true
        // It ends with a `goOn`: once the time is over, the folder may be on its
        // way home.
        await goThrough(goOn, until, wanted)
        noteSoon(passed)
        if (withoutFile().length === 0 && isWhole()) return
      } catch (error) {
        goOn()
        if (isLookOpen) isLookBroken = true
        say(`funds: a new sign-in did not end: ${errorMessage(error)}`)
      }
      if (!hasNextSession(until)) return
      await sleep(PEER_RELOGIN_PAUSE_MS)
      goOn()
    }
  }

  const sayWhatIsMissing = (): void => {
    const { odd, maybeSweeps } = meaning()
    const { opened } = folder!.run
    const others = [
      ...new Set(otherTypes),
      'one that the peer does not show'
    ].join(', or ')
    for (const tx of odd) {
      const { txid, currency, date, savedType, isFileRead, isHeld } = tx
      const { isUnclear } = tx
      const until = new Date(heldUntil(date, opened)).toISOString()
      const held = isHeld ? ` The keys are held until ${until}` : ''
      if (savedType != null) {
        say(
          `funds: ${txid}: this ${currency} transaction is a ${savedType}, entered as a send: its spread is not in the ledger.${held}`
        )
      } else if (isUnclear) {
        say(
          `funds: ${txid}: this ${currency} transaction of a leased wallet may be another holder's, so it is not in the ledger.${held}`
        )
      } else if (isFileRead) {
        say(
          `funds: ${txid}: nothing explains this ${currency} transaction: entered as a send.${held}`
        )
      } else {
        say(
          `funds: ${txid}: nothing explains this ${currency} transaction: entered as a send. If it was a swap, its spread is not in the ledger, and it may have paid a wallet that is not escrowed (${others}).${held}`
        )
      }
    }
    for (const currency of maybeSweeps) {
      say(
        `funds: a payment that came in may be the phone's sweep of a ${currency} key: its fee is not in the ledger`
      )
    }
    if (unseen.size > 0) {
      say(
        `funds: nobody could look whether these wallets got money: ${typesText([
          ...unseen.values()
        ])}`
      )
    }
  }

  const beginReturns = async (): Promise<void> => {
    await beginReturnOf(leases)
  }
  const beginReturnOf = async (given: Lease[]): Promise<void> => {
    const out = given.filter(({ isBegun, isBack }) => !isBegun && !isBack)
    if (out.length === 0) return
    for (const lease of out) lease.isBegun = true
    const { isLate } = await within(after, BEGIN_RELEASE_MS, async () => {
      await Promise.all(
        out.map(async ({ leaseId }) => {
          await pool.beginRelease(leaseId).catch((error: unknown) => {
            say(`funds: a lease is still out: ${errorMessage(error)}`)
          })
        })
      )
    })
    if (isLate) say('funds: a release was not sent yet, and is asked for again')
  }

  const stop = (): void => {
    if (isStopped) return
    isStopped = true
    // They may fail before the end comes, just because of this:
    abandoned.push(...unanswered)
  }

  const endWith = async (passed: boolean): Promise<void> => {
    for (const { what, by } of abandoned) {
      faults.add(
        `${what} had no answer as the scenario ended: the spec has to await each ${by}`
      )
    }
    // One that is being opened just now closes itself, in `open`:
    if (folder == null) return
    const began = now().getTime()
    const until = began + READ_SYNC_MS
    const { isLate, error } = await within(after, READ_MS, async goOn => {
      await readAll(goOn, until)
    })
    if (isLate) {
      say(`funds: the reads took more than ${READ_MS / MINUTES} minutes`)
    }
    if (error != null) {
      say(`funds: ${errorMessage(error)}`)
      // Every wallet was read, but the look for money with no escrowed key did
      // not end, so the scenario may not pass:
      if (isWhole()) faults.add(errorMessage(error))
    }
    if (isWhole() && withoutFile().length > 0) {
      noteSoon(passed)
      const { isLate } = await within(after, SIGN_IN_MS, async goOn => {
        await signInAnew(goOn, passed)
      })
      if (isLate) {
        say(
          `funds: the new sign-ins took more than ${
            SIGN_IN_MS / MINUTES
          } minutes`
        )
      }
    }
    // Nothing is read from here on, so the wallets can go back:
    const returns = beginReturns()
    // The folder may go home after this, so no writer is left behind:
    writeUntil = Math.max(now().getTime() + KEYS_MS, began + KEYS_LEAST_MS)
    // For a process that dies during this wait: its folder is held as one whose
    // end was not seen whole.
    if (withoutKey().length > 0) noteSoon(passed, true)
    await Promise.all(writers)
    // All that is known, with the keys that are there by now. Its error counts:
    const lastNote = noteEnd(passed).then(
      () => undefined,
      (error: unknown) => ({ error })
    )
    // Above all when run.json could not be written and does not have it:
    sayWhatIsMissing()
    const failed = await lastNote
    await returns
    if (failed != null) throw failed.error
  }

  const fault = (): string | undefined => {
    const whys = folder == null ? [...faults] : faultsNow()
    if (folder != null && !(isEnded && isWhole())) {
      const types = unreadTypes()
      whys.unshift(
        types.length > 0
          ? `not all wallets were read (${typesText(
              types
            )}): what they sent or swapped is not in the ledger`
          : isRunning
          ? "the scenario's own code still ran as its wallets were read: what it sent or swapped later is not in the ledger"
          : isListed
          ? "the scenario's end was cut short: what it sent or swapped may not be in the ledger"
          : "the list of the account's wallets was not gone through to its end: nobody knows whether one that is not in the escrow got money"
      )
    }
    return whys.length === 0 ? undefined : `funds: ${whys.join('; ')}`
  }

  return {
    live: {
      fund: async (...args) =>
        await forSpec(
          named(
            `a payment of ${args[0]}`,
            'ctx.fund',
            async () => await pay(...args)
          )
        ),
      lease: async (...args) =>
        await forSpec(
          named(
            `a lease on ${args[0]}`,
            'ctx.lease',
            async () => await borrow(...args)
          )
        ),
      release: async () => {
        await forSpec(release())
      },
      oneRunKey: async currency => await forSpec(oneRunKey(currency))
    },
    onAccount: (account, isShared) => {
      latest = { account, isShared }
    },
    stop,
    endScenario: async (passed, isCodeOver = true) => {
      stop()
      isOver = true
      isRunning = !isCodeOver
      await endWith(passed).catch((error: unknown) => {
        faults.add(errorMessage(error))
      })
      isEnded = true
      const why = fault()
      if (why != null) say(why)
      await beginReturns()
    },
    beginReturns: async () => {
      const keys = within(after, BEGIN_RELEASE_MS, async () => {
        await Promise.all(writers)
      })
      await beginReturns()
      if ((await keys).isLate) {
        say('funds: a key that the end found may not be in the escrow')
      }
    },
    fault,
    folder: () => folder?.name,
    costUsd: () => usdOf(costs.values())
  }
}

// The way home ----------------------------------------------------------------

/** What a way home says of one folder. */
export interface WentHome {
  /** What it cost more, in USD. */
  costUsd: number
  /** Why its command may not pass: leases that nobody asked back. */
  fault?: string
}

export interface WayHomeDeps {
  say: (line: string) => void
  now: () => Date
  sleep: (ms: number) => Promise<void>
  after?: After
}

/**
 * Brings the folders of a command home, each key asked for once. It also gives
 * back, or joins the return of, every lease that is not known to be home, and
 * adds what that cost. It ends after WAY_HOME_MS, and what is not home then
 * stays under `open/` for `escrow sweep`. Never throws, and is no failure of any
 * test, but for a `fault`.
 */
export async function wayHome(
  { pool, escrow }: FundsAccess,
  deps: WayHomeDeps,
  names: string[]
): Promise<Map<string, WentHome>> {
  const { now, sleep, after = realAfter } = deps
  let isOver = false
  const say = (line: string): void => {
    if (!isOver) deps.say(line)
  }
  const costs = new Map(names.map(name => [name, new Map<string, number>()]))
  const begun = new Map<string, Settled>()
  /** The folders that another process finished. */
  const gone = new Set<string>()
  /** The leases to give back, and how many of each folder nobody asked for. */
  let leaseCount = 0
  const unasked = new Map<string, number>()
  const start = now().getTime()
  const { error } = await within(after, WAY_HOME_MS, async goOn => {
    const folders: EscrowFolder[] = []
    const loads = new Places(FOLDERS_AT_ONCE)
    await Promise.all(
      names.map(async name => {
        try {
          const folder = await loads.take(name, async () => {
            const files = await escrow.files('open', name)
            return await escrow.load({ place: 'open', name, files })
          })
          if (folder == null) gone.add(name)
          else folders.push(folder)
        } catch (error) {
          say(`funds: ${name}: ${errorMessage(error)}`)
        }
      })
    )
    goOn()
    const out = folders
      .filter(folder => unfitOf(folder) == null)
      .flatMap(({ name, run }) =>
        run.leases
          .filter(({ isBack }) => isBack !== true)
          .map(lease => ({ ...lease, name }))
      )
    leaseCount = out.length
    for (const { name } of out) unasked.set(name, (unasked.get(name) ?? 0) + 1)
    // A return that a scenario of this process began has a connection as well:
    const begunCount = pool.openReturns()
    const atOnce = Math.max(1, RELEASES_AT_ONCE - begunCount)
    if (leaseCount > atOnce) {
      const beside = begunCount > 0 ? `, ${begunCount} begun before` : ''
      say(
        `funds: ${leaseCount} leases to give back, and a command asks for ${RELEASES_AT_ONCE} at once${beside}: the other ${
          leaseCount - atOnce
        } wait for their turn`
      )
    }
    const places = new Places(atOnce)
    const releases = out.map(async ({ name, leaseId, chain }) => {
      const { length } = POOL_CURRENCIES.filter(
        ({ pluginId }) => pluginId === chain
      )
      await places.take(name, async () => {
        goOn()
        unasked.set(name, (unasked.get(name) ?? 0) - 1)
        try {
          const returned = await pool.release(leaseId, Math.max(1, length))
          for (const { txid, feeUsd } of returned) {
            costs.get(name)?.set(txid, feeUsd)
          }
        } catch (error) {
          say(
            `funds: ${name}: ${errorMessage(
              error
            )}. The pool goes on with the return of the ${chain} lease by itself`
          )
        }
      })
    })
    await Promise.all([
      settleFolders({ pool, now, sleep, say }, folders, {
        keepKeys: true,
        repeats: false,
        patienceMs: WAY_HOME_MS - (now().getTime() - start),
        onBegin: settled => {
          begun.set(settled.folder, settled)
        }
      }),
      ...releases
    ])
  })
  if (error != null) say(`funds: ${errorMessage(error)}`)

  let left = 0
  for (const name of names) {
    const settled = begun.get(name)
    if (gone.has(name) || settled?.state === 'swept') {
      say(`funds: ${name}: all is home`)
      continue
    }
    ++left
    const { state, reason, hold } = settled ?? {}
    const why =
      state === 'held' && hold != null
        ? `its keys are held until ${hold.until.toISOString()} (${hold.why})${
            reason == null || reason === ''
              ? ''
              : `. Not all came home: ${reason}`
          }`
        : state === 'no turn'
        ? 'no time was left for it'
        : state === 'down'
        ? 'the pool is down'
        : reason ?? 'it is not finished'
    say(`funds: ${name}: stays under open/: ${why}`)
  }
  if (left > 0) say('funds: escrow sweep brings home what is left')

  let unaskedCount = 0
  for (const count of unasked.values()) unaskedCount += count
  const fault = `${unaskedCount} of ${leaseCount} leases were not asked back: a command asks for ${RELEASES_AT_ONCE} at once, and its ${
    WAY_HOME_MS / MINUTES
  } minutes were over`
  if (unaskedCount > 0) {
    say(
      `funds: ${fault}. None is lost: the pool takes each back by itself, at the latest ${LEASE_MINUTES} minutes after it was lent. What that costs is not in costUsd. Start fewer scenarios that lease in one command`
    )
  }
  isOver = true

  return new Map(
    names.map(name => [
      name,
      {
        costUsd: usdOf([
          ...(costs.get(name)?.values() ?? []),
          ...(begun.get(name)?.costs.values() ?? [])
        ]),
        fault: (unasked.get(name) ?? 0) > 0 ? fault : undefined
      }
    ])
  )
}
