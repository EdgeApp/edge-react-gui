// The steps of `escrow selftest` (escrowCli.ts): the pool, the escrow and the
// way home once through with real money, and with no phone.
//
//   - A fresh account on a stack that is up, a one-run Litecoin key and a fresh
//     Litecoin wallet. Each key has a folder of its own, since the pool brings
//     the two home in different ways.
//   - Both keys are in the escrow, and were read back, before either is paid.
//   - Both folders are noted as ended once the peer shows the wallet's payment.
//     Until then a sweep of another process passes them over, as it does with
//     those of any scenario that may still run.
//   - A selftest that stops before that leaves both to `escrow sweep`.
//   - What it wrote is searched for the keys however it ended.

import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'

import { asArray, asObject, asString, type Cleaner } from 'cleaners'

import { errorMessage } from '../../src/util/errorMessage'
import type { FreshAccount } from '../core/context'
import { PEER_POLL_MS } from '../rigs/edgeCli'
import { asAddressesAnswer } from '../rigs/peerWallets'
import type { PoolCurrency } from './currencies'
import { type CliSession, cliStep } from './edgeCli'
import { Blocked, HarnessFault } from './errors'
import type { EscrowFolder, FundNote } from './escrow'
import { makeFreshAccounts } from './freshAccount'
import {
  asMadeWallet,
  asRawKeys,
  failedFundOf,
  type LaneFunds,
  openLaneFunds
} from './funds'
import { findRunKeys } from './oneRun'
import type { RunDeps } from './run'
import { type Settled, settleFolders } from './settle'
import { stackSuffix, stampOf } from './stacks/names'
import { noStackKeys } from './stacks/pool'
import { makeWif } from './wif'

const MINUTES = 60 * 1000

const CURRENCY = 'litecoin'
/**
 * What each key gets, in litoshi: well above the fee of a sweep, which is about
 * 72000 at the highest rate that Litecoin's plugin takes.
 */
export const SELFTEST_AMOUNT = '200000'
/** How long the peer has to show the wallet's payment. */
const SEEN_MS = 30 * MINUTES
/** How long both folders have to come home. */
const SELFTEST_PATIENCE_MS = 60 * MINUTES

export type SelftestDeps = Pick<
  RunDeps,
  | 'config'
  | 'say'
  | 'now'
  | 'sleep'
  | 'readStack'
  | 'control'
  | 'edgeCli'
  | 'funds'
>

export interface SelftestOptions {
  /** A stack that is up: its id, or a handle file. */
  stack: string
  checkout: string
}

const asTxids = asObject({
  transactions: asArray(asObject({ txid: asString }))
})

export interface Selftested {
  /** What became of each of its two folders. */
  settled: Settled[]
  /** Where a file that it wrote has a key, or could not be searched. */
  leaked?: string
}

/** Runs the selftest. One that stops before the way home throws. */
export async function runSelftest(
  deps: SelftestDeps,
  { stack: ref, checkout }: SelftestOptions
): Promise<Selftested> {
  const { config, say, now, sleep } = deps
  // The pool first, so that nothing is made when it cannot pay:
  const funds = await openLaneFunds(deps.funds, say)
  const row = funds.currencies.find(({ currency }) => currency === CURRENCY)
  if (row == null) throw new Blocked(`the fund pool holds no ${CURRENCY}`)
  const { apiKeys, ...stack } = await deps.readStack(ref)
  if (apiKeys == null) throw new Blocked(noStackKeys(stack.name))
  const { open } = await deps.edgeCli(checkout)

  const runId = `${stampOf(now())}-${stackSuffix()}`
  const runDir = join(config.runsDir, `escrow-selftest-${runId}`)
  mkdirSync(runDir, { recursive: true })
  const cli = open({ stackName: stack.name, runDir, key: apiKeys.cli })
  const folders: EscrowFolder[] = []
  const close = async (): Promise<void> => {
    await cli.close().catch((error: unknown) => {
      say(`the CLI session did not close: ${errorMessage(error)}`)
    })
  }
  try {
    const control = deps.control(stack)
    const accounts = makeFreshAccounts({ cli, control, runId })
    const account = await accounts.freshAccount()
    await payBoth(deps, { cli, account, funds, row, runId, folders })
  } catch (error) {
    for (const { name } of folders) say(`${name}: stays under open/`)
    if (folders.length > 0) say('escrow sweep brings home what is left')
    await close()
    const leaked = findRunKeys(runDir, say)
    if (leaked == null) throw error
    throw new HarnessFault(`${errorMessage(error)}; ${leaked}`)
  }
  await close()

  const settled = await settleFolders(
    { pool: funds.pool, now, sleep, say },
    folders,
    { keepKeys: false, patienceMs: SELFTEST_PATIENCE_MS, repeats: true }
  )
  return { settled, leaked: findRunKeys(runDir, say) }
}

/** Escrows both keys, pays them, and waits until the wallet shows its payment. */
async function payBoth(
  { say, now, sleep }: SelftestDeps,
  bench: {
    cli: CliSession
    account: FreshAccount
    funds: LaneFunds
    row: PoolCurrency
    runId: string
    /** Filled in as each is made, so that a failure can name them. */
    folders: EscrowFolder[]
  }
): Promise<void> {
  const { cli, account, funds, row, runId, folders } = bench
  const { pool, escrow } = funds
  const { currency, walletType } = row
  const step = async <T>(args: string[], clean: Cleaner<T>): Promise<T> => {
    const answer = await cliStep(cli, args, {
      EDGE_CLI_SESSION: account.sessionId
    })
    try {
      return clean(answer)
    } catch {
      throw new HarnessFault(
        `${args[0]} answered in another form than expected`
      )
    }
  }
  const openFolder = async (lane: string): Promise<EscrowFolder> => {
    const folder = await escrow.open(
      { runId, lane, scenario: 'selftest', surface: 'none' },
      now()
    )
    folders.push(folder)
    return folder
  }

  // Both keys in the escrow. What the CLI answers from here on holds one:
  cli.withholdAnswers()
  const { wif, address: wifAddress } = makeWif(currency)
  const wifFolder = await openFolder('selftest-wif')
  await wifFolder.addKey(
    { name: 'One-run key', walletType, kind: 'wif', address: wifAddress },
    { wif }
  )
  const name = 'Selftest'
  const { walletId } = await step(
    ['create-currency-wallet', `--wallet-type=${walletType}`, `--name=${name}`],
    asMadeWallet
  )
  await step(['wait-for-all-wallets'], asObject({}))
  const wallet = `--wallet-id=${walletId}`
  const walletFolder = await openFolder('selftest-wallet')
  await walletFolder.addKey(
    { name, walletType, kind: 'wallet' },
    await step(['get-raw-private-key', wallet], asRawKeys)
  )
  const { addresses } = await step(['get-addresses', wallet], asAddressesAnswer)
  if (addresses.length === 0) {
    throw new HarnessFault('get-addresses answered no address')
  }
  say('escrow selftest: both keys are in the escrow')

  const pay = async (
    folder: EscrowFolder,
    address: string
  ): Promise<string> => {
    const requestId = randomUUID()
    const nativeAmount = SELFTEST_AMOUNT
    const [{ n }] = folder.keys
    await folder.note(run => {
      run.funds.push({
        requestId,
        key: n,
        currency,
        nativeAmount,
        state: 'asked'
      })
    })
    const noteFund = async (change: Partial<FundNote>): Promise<void> => {
      await folder.note(run => {
        Object.assign(run.funds[0], change)
      })
    }
    const { lane, scenario, surface } = folder.run
    const paid = await pool
      .fund({
        runId,
        lane,
        scenario,
        surface,
        requestId,
        currency,
        address,
        nativeAmount
      })
      .catch(async (error: unknown) => {
        // The pool's own error is what is told, whatever becomes of the note:
        await noteFund(failedFundOf(error)).catch((noteError: unknown) => {
          say(`${folder.name}: ${errorMessage(noteError)}`)
        })
        throw error
      })
    await noteFund({ state: 'paid', id: paid.id, txid: paid.txid })
    return paid.txid
  }
  await pay(wifFolder, wifAddress)
  const txid = await pay(walletFolder, addresses[0].publicAddress)
  say('escrow selftest: both are paid')

  const deadline = now().getTime() + SEEN_MS
  for (;;) {
    const { transactions } = await step(
      ['get-transactions', wallet, '--limit=0', '--spam-threshold=0'],
      asTxids
    )
    if (transactions.some(tx => tx.txid === txid)) break
    if (now().getTime() >= deadline) {
      throw new Blocked(
        `the wallet does not show its payment after ${
          SEEN_MS / MINUTES
        } minutes`
      )
    }
    await sleep(PEER_POLL_MS)
  }
  // It sends and swaps nothing, so nothing holds the keys from here on:
  const at = now().toISOString()
  for (const folder of folders) {
    await folder.note(run => {
      run.ended = { at, passed: true }
    })
  }
  say('escrow selftest: the wallet shows its payment')
}
