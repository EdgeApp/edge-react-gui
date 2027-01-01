// An account that a phone and the CLI share, as the CLI shows it, and a bench
// that puts it beside the escrow and the pool of escrowBench.ts.
//
// What the phone saved of a transaction behaves as in core: it is a file that
// the phone pushes some time later. `wallet-sync` brings it to the peer's disk,
// but a session that has seen the transaction never reads it. Only a session
// that signs in after that does, and only when no other one of the account is
// open (EdgeApp/edge-core-js#759).
//
// A wallet that the peer makes or imports shows nothing of the chain until its
// engine has synced, some seconds later. So does each wallet of a session that
// signs in with a password, for `resyncMs`. The first one has synced before the
// test begins.

import assert from 'node:assert/strict'

import type { FreshAccount } from '../../core/context'
import { IMPORT_FORMATS } from '../../fundPool/test/fakeEngine'
import { POOL_CURRENCIES, type PoolCurrency } from '../currencies'
import {
  type LaneFunds,
  makeScenarioFunds,
  type RunnerFunds,
  wayHome,
  type WentHome
} from '../funds'
import type {
  FundAsk,
  LeaseAsk,
  Paid,
  PoolBudget,
  PoolClient,
  PoolLease,
  Returned
} from '../pool'
import { isRemembered } from '../redact'
import type { RunDeps } from '../run'
import { type EscrowBench, escrowBench } from './escrowBench'

interface Row {
  txid: string
  nativeAmount: string
  networkFee: string
  parentNetworkFee?: string
  date: number
  blockHeight: number
  confirmations?: string
  isSend: boolean
}

/** What a phone saved of a transaction. */
export interface PhoneFile {
  savedAction?: object
  spendTargets?: Array<{ publicAddress: string }>
}

interface FakeWallet {
  walletId: string
  name: string | null
  type: string
  keys: Record<string, unknown>
  address: string
  isArchived: boolean
  isLoaded: boolean
  /** When its engine has synced, in ms. It can be `Infinity`. */
  syncsAt: number
  tokens: Set<string>
  /** By token id, and '' for the coin. */
  rows: Map<string, Row[]>
}

export interface SendSpec {
  from: string
  /** A name of `POOL_CURRENCIES`. */
  currency: string
  amount: string
  fee?: string
  /** Another wallet of the account that shows it as it came in. */
  to?: string
  txid: string
  file?: PhoneFile
  /** `read` is one that this session has read; else ms from now, or never. */
  pushed?: 'read' | 'never' | number
  inBlock?: boolean
  /** In ms from now. */
  at?: number
}

export const currency = (name: string): PoolCurrency => {
  const found = POOL_CURRENCIES.find(item => item.currency === name)
  assert.ok(found != null, `no currency ${name}`)
  return found
}

let made = 0

// The type is what it answers:
// eslint-disable-next-line @typescript-eslint/explicit-function-return-type
export function fakeFundedPeer(
  now: () => Date,
  /** The address that an import text opens on a chain, for a chain that has one. */
  addressOf?: (pluginId: string, importText: string) => string
) {
  const wallets = new Map<string, FakeWallet>()
  const files = new Map<string, { file: PhoneFile; pushedAt: number }>()
  /** The files on the peer's disk, and those that each session has read. */
  const disk = new Set<string>()
  const sessions = new Map<string, { read: Set<string>; began: number }>()
  const calls: Array<{ args: string[]; env: Record<string, string> }> = []
  let withheld = false

  const walletOf = (walletId: string): FakeWallet => {
    const wallet = wallets.get(walletId)
    assert.ok(wallet != null, `no wallet ${walletId}`)
    return wallet
  }
  const addWallet = (
    type: string,
    more: { name?: string | null; importText?: string; address?: string } = {}
  ): string => {
    const n = ++made
    const pluginId = type.replace('wallet:', '')
    const { name = 'Mine' } = more
    const { importText = `made up seed words of wallet ${n} end` } = more
    const { address = addressOf?.(pluginId, importText) ?? `Addr${n}x` } = more
    wallets.set(`wallet-${n}`, {
      ...{ walletId: `wallet-${n}`, name, type, address },
      keys: {
        // Core makes a wallet's keys, and an import keeps its text:
        dataKey: `made up data key ${n} end`,
        [`${pluginId}Key`]: importText,
        ...IMPORT_FORMATS[pluginId]
      },
      ...{ isArchived: false, isLoaded: true, syncsAt: 0 },
      ...{ tokens: new Set(), rows: new Map() }
    })
    return `wallet-${n}`
  }
  const addRow = (
    walletId: string,
    { tokenId }: PoolCurrency,
    row: Row
  ): void => {
    const { rows } = walletOf(walletId)
    const key = tokenId ?? ''
    rows.set(key, [...(rows.get(key) ?? []), row])
  }

  const peer = {
    calls,
    wallets,
    walletOf,
    addWallet,
    isWithheld: () => withheld,
    /** Another session of the account is open, which keeps core's old state. */
    hasOtherSession: false,
    /** How long a wallet that the peer makes or imports takes to sync. */
    syncMs: 5000,
    /** How long each wallet takes to sync in a new session. */
    resyncMs: 4000,
    /** Throws for a call to fail, or waits for one that hangs. */
    onCall: async (_command: string, _args: string[]): Promise<void> => {},
    signIn: (began = -Infinity): string => {
      const id = `sess_${++made}`
      const read = new Set(peer.hasOtherSession ? [] : disk)
      sessions.set(id, { read, began })
      return id
    },
    /** Something comes in. */
    receive: (
      walletId: string,
      name: string,
      amount: string,
      txid: string,
      more: { fee?: string; inBlock?: boolean; at?: number } = {}
    ): void => {
      const { fee = '0', inBlock = true, at = 0 } = more
      addRow(walletId, currency(name), {
        ...{ txid, nativeAmount: amount, networkFee: fee, isSend: false },
        date: (now().getTime() + at) / 1000,
        blockHeight: inBlock ? 100 : 0
      })
    },
    /** The phone sends. */
    send: (spec: SendSpec): void => {
      const { from, amount, fee = '10', to, txid } = spec
      const { file, pushed = 'read', inBlock = true, at = 0 } = spec
      const asset = currency(spec.currency)
      const row = {
        ...{ txid, isSend: true, blockHeight: inBlock ? 100 : 0 },
        date: (now().getTime() + at) / 1000
      }
      const coin = POOL_CURRENCIES.find(
        item => item.pluginId === asset.pluginId && item.tokenId == null
      )
      assert.ok(coin != null)
      if (asset.tokenId == null) {
        const nativeAmount = String(-(BigInt(amount) + BigInt(fee)))
        addRow(from, asset, { ...row, nativeAmount, networkFee: fee })
      } else {
        addRow(from, asset, {
          ...{ ...row, nativeAmount: `-${amount}`, networkFee: '0' },
          parentNetworkFee: fee
        })
        addRow(from, coin, {
          ...{ ...row, nativeAmount: `-${fee}`, networkFee: fee }
        })
      }
      if (to != null) {
        peer.receive(to, spec.currency, amount, txid, { inBlock, at, fee })
      }
      if (file == null) return
      const soon = typeof pushed === 'number' ? now().getTime() + pushed : 0
      const pushedAt = pushed === 'never' ? Infinity : soon
      files.set(txid, { file, pushedAt })
      if (pushed === 'read') {
        disk.add(txid)
        for (const { read } of sessions.values()) read.add(txid)
      }
    },
    run: async (args: string[], env: Record<string, string>) => {
      const [command, ...rest] = args
      calls.push({ args, env })
      const ok = (body: object): object => ({
        ...{ code: 0, stdout: JSON.stringify(body), stderr: '' }
      })
      const refused = (code: string): object => ({
        ...{ code: 1, stdout: '' },
        stderr: JSON.stringify({ error: { code, message: 'words of the CLI' } })
      })
      const flag = (name: string): string | undefined =>
        rest.find(arg => arg.startsWith(`--${name}=`))?.slice(name.length + 3)
      const answer = async (): Promise<object> => {
        await peer.onCall(command, args)
        if (command === 'create-account') {
          return ok({ sessionId: peer.signIn() })
        }
        if (command === 'account-info') {
          // 32 bytes of 1, in base58:
          const rootLoginId = '4vJ9JU1bJJE96FWSJKvHsmmFADCg4gpZQff4P3bkLKi'
          return ok({ rootLoginId })
        }
        if (command === 'login-with-password') {
          return ok({ sessionId: peer.signIn(now().getTime()) })
        }
        const session = env.EDGE_CLI_SESSION
        const opened = sessions.get(session)
        if (opened == null) return refused('SESSION_NOT_FOUND')
        const { read, began } = opened
        const hasSynced = ({ syncsAt }: FakeWallet): boolean =>
          now().getTime() >= Math.max(syncsAt, began + peer.resyncMs)
        if (command === 'logout') {
          sessions.delete(session)
          return ok({ ok: true })
        }
        const active = [...wallets.values()].filter(item => !item.isArchived)
        if (command === 'sync' || command === 'wait-for-all-wallets') {
          return ok({ unloadedWallets: [] })
        }
        if (command === 'currency-wallets') {
          return ok({
            currencyWallets: active
              .filter(item => item.isLoaded)
              .map(item => ({
                ...item,
                syncStatus: { totalRatio: hasSynced(item) ? 1 : 0 }
              })),
            unloadedWallets: active
              .filter(item => !item.isLoaded)
              .map(({ walletId, type }) => ({ walletId, walletType: type }))
          })
        }
        if (command === 'create-currency-wallet') {
          const importText =
            flag('import-text') === '@env'
              ? env.EDGE_CLI_IMPORT_TEXT
              : undefined
          const walletId = addWallet(flag('wallet-type') ?? '', {
            ...{ name: flag('name'), importText }
          })
          const made = walletOf(walletId)
          made.syncsAt = now().getTime() + peer.syncMs
          return ok(made)
        }
        const wallet = wallets.get(flag('wallet-id') ?? '')
        if (wallet == null || wallet.isArchived || !wallet.isLoaded) {
          return refused('WALLET_NOT_FOUND')
        }
        const shown = hasSynced(wallet) ? wallet.rows : new Map<string, Row[]>()
        switch (command) {
          case 'get-raw-private-key':
            assert.ok(withheld, 'a key would be in cli.log')
            return ok(wallet.keys)
          case 'get-addresses':
            return ok({ addresses: [{ publicAddress: wallet.address }] })
          case 'change-enabled-token-ids':
            wallet.tokens.add(flag('add') ?? '')
            return ok({ ok: true })
          case 'wallet-sync':
            for (const [txid, { pushedAt }] of files) {
              if (now().getTime() >= pushedAt) disk.add(txid)
            }
            return ok({ ok: true })
          case 'get-num-transactions':
            return ok({ numTransactions: shown.get('')?.length ?? 0 })
          case 'balance-map':
            return ok({
              balances: [...shown].map(([tokenId, rows]) => ({
                ...{ tokenId, nativeAmount: rows[0]?.nativeAmount ?? '0' }
              }))
            })
          case 'get-transactions': {
            assert.ok(rest.includes('--limit=0'), 'the listing has a limit')
            assert.ok(rest.includes('--spam-threshold=0'))
            const rows = shown.get(flag('token-id') ?? '') ?? []
            return ok({
              transactions: rows.map(row => ({
                ...row,
                ourReceiveAddresses: row.nativeAmount.startsWith('-')
                  ? []
                  : [wallet.address],
                ...(read.has(row.txid) && row.isSend
                  ? files.get(row.txid)?.file
                  : {})
              }))
            })
          }
        }
        throw new Error(`The fake peer has no ${command}`)
      }
      return (await answer()) as {
        code: number
        stdout: string
        stderr: string
      }
    },
    withholdAnswers: () => {
      withheld = true
    }
  }
  return peer
}
export type FakeFundedPeer = ReturnType<typeof fakeFundedPeer>

export interface FundedBench extends EscrowBench {
  peer: FakeFundedPeer
  /** The peers of a run's or a lane's sessions, which `giveFunds` opens. */
  peers: FakeFundedPeer[]
  /** The lanes that the pool says ran today. */
  ranToday: PoolBudget['ranToday']
  /** What was asked of the pool beside `recover`, `record` and `budget`. */
  asked: {
    funds: FundAsk[]
    leases: LeaseAsk[]
    /** The leases whose return was begun, and those it was waited for. */
    begun: string[]
    released: string[]
  }
  /** Answers in place of the pool. */
  answers: {
    fund?: (ask: FundAsk) => Promise<Paid>
    lease?: (ask: LeaseAsk) => Promise<PoolLease>
    release?: (leaseId: string) => Promise<Returned>
    beginRelease?: (leaseId: string) => Promise<void>
  }
  funds: LaneFunds
  client: PoolClient
  /** One scenario, in a fresh account unless `account` says otherwise. */
  scenario: (account?: 'none' | 'shared') => RunnerFunds
  /** Runs work to its end, however long it waits. */
  run: <T>(work: Promise<T>) => Promise<T>
  home: (...folders: string[]) => Promise<Map<string, WentHome>>
}

/** The names of the currencies that the bench's pool holds. */
const HELD = [
  ...['litecoin', 'bitcoin', 'dogecoin', 'base', 'base-usdc'],
  ...['solana', 'xrp']
]

export function fundedBench(): FundedBench {
  const bench = escrowBench()
  const { clock, deps, escrow, s3 } = bench
  const peer = fakeFundedPeer(clock.now)
  const peers = [peer]
  const ranToday: PoolBudget['ranToday'] = []
  const asked: FundedBench['asked'] = {
    ...{ funds: [], leases: [], begun: [], released: [] }
  }
  const answers: FundedBench['answers'] = {}
  let paid = 0

  /** Every key file's text, wherever it is. */
  const keyFiles = (): string[] =>
    [...s3.objects]
      .filter(([name]) => !name.endsWith('/run.json'))
      .map(([, body]) => body.toString())
  const pay = (ask: FundAsk): Paid => {
    const n = ++paid
    const txid = `fund${n}`
    const payee = peers.find(item =>
      [...item.wallets.values()].some(({ address }) => address === ask.address)
    )
    const wallet = [...(payee?.wallets.values() ?? [])].find(
      item => item.address === ask.address
    )
    // The rule above all others: no money before its key is in the escrow.
    if (payee != null && wallet != null) {
      const text = JSON.stringify(wallet.keys)
      assert.ok(keyFiles().includes(text), 'paid a key that is not escrowed')
      payee.receive(wallet.walletId, ask.currency, ask.nativeAmount, txid)
    }
    return { id: `id-${n}`, txid, feeUsd: 0.01 }
  }
  const client: PoolClient = {
    ...deps.pool,
    budget: async goOn => {
      const budget = await deps.pool.budget(goOn)
      return {
        ...{ ...budget, ranToday },
        balances: HELD.map(name => ({
          ...{ currency: name, belowFloor: false }
        }))
      }
    },
    fund: async (ask, goOn) => {
      goOn?.()
      asked.funds.push(ask)
      return (await answers.fund?.(ask)) ?? pay(ask)
    },
    lease: async (ask, goOn) => {
      goOn?.()
      asked.leases.push(ask)
      const own = await answers.lease?.(ask)
      if (own != null) return own
      const n = asked.leases.length
      return {
        ...{ leaseId: `lease-${n}`, walletType: `wallet:${ask.chain}` },
        ...{
          address: `Leased${n}x`,
          importText: `made up leased key ${n} end`
        },
        expiresAt: new Date(
          clock.now().getTime() + ask.ttlMinutes * 60_000
        ).toISOString(),
        topUp: null
      }
    },
    release: async leaseId => {
      asked.released.push(leaseId)
      return (await answers.release?.(leaseId)) ?? []
    },
    openReturns: () => 0,
    beginRelease: async leaseId => {
      await answers.beginRelease?.(leaseId)
      asked.begun.push(leaseId)
    }
  }
  const funds: LaneFunds = {
    ...{ pool: client, escrow, lane: 'funds-a' },
    currencies: POOL_CURRENCIES.filter(item => HELD.includes(item.currency))
  }
  const after = (ms: number, run: () => void): (() => void) =>
    clock.after(ms, run)

  return {
    ...bench,
    ...{ peer, peers, ranToday, asked, answers, funds, client },
    run: async work => await clock.run(work),
    scenario: account => {
      const made = makeScenarioFunds({
        ...{ cli: peer as any, funds, runId: 'run-1' },
        ...{ scenario: 'send/coins#plain', surface: 'ios-app' },
        ...{ say: deps.say, now: clock.now, sleep: deps.sleep, after }
      })
      if (account !== 'none') {
        const fresh: FreshAccount = {
          ...{
            username: 'e2e-user',
            password: 'made-up-password',
            pin: '1111'
          },
          ...{ loginId: 'login', sessionId: peer.signIn() }
        }
        made.onAccount(fresh, account === 'shared')
      }
      return made
    },
    home: async (...folders) =>
      await clock.run(
        wayHome(
          funds,
          { say: deps.say, now: clock.now, sleep: deps.sleep, after },
          folders
        )
      )
  }
}

/**
 * Lets a bench's clock pass until a run or a lane is over. Such work also waits
 * for files and sockets, which the clock knows nothing of and gives up on.
 */
export async function drive<T>(
  { clock }: FundedBench,
  work: Promise<T>
): Promise<T> {
  for (;;) {
    try {
      return await clock.run(work)
    } catch (error) {
      const { message } = error as Error
      if (message !== 'Nothing will ever end this') throw error
      await new Promise(resolve => setTimeout(resolve, 2))
    }
  }
}

/** Has a run's dependencies take funds from a bench, each with its own peer. */
export function giveFunds(
  deps: RunDeps & { events: string[] },
  bench: FundedBench
): void {
  deps.now = bench.clock.now
  deps.sleep = bench.deps.sleep
  deps.funds = async () => {
    deps.events.push('funds')
    return { pool: bench.client, escrow: bench.escrow }
  }
  deps.edgeCli = async () => ({
    open: () => {
      const peer = fakeFundedPeer(bench.clock.now)
      bench.peers.push(peer)
      return {
        ...{ run: peer.run, withholdAnswers: peer.withholdAnswers },
        close: async () => {
          deps.events.push('cli close')
        },
        abort: () => {}
      }
    }
  })
}

/** Fails when a line or a run.json has a key, or one is not remembered. */
export function checkNoKeys(bench: FundedBench): void {
  const secrets = bench.peers
    .flatMap(({ wallets }) => [...wallets.values()])
    .flatMap(({ keys }) =>
      Object.entries(keys)
        .filter(([name]) => name.endsWith('Key'))
        .map(([, value]) => String(value))
    )
  const runs = [...bench.s3.objects]
    .filter(([name]) => name.endsWith('/run.json'))
    .map(([, body]) => body.toString())
  for (const secret of secrets) {
    for (const text of [...bench.lines, ...runs]) {
      assert.ok(!text.includes(secret), 'a key is in a line')
    }
  }
  for (const body of bench.s3.objects.values()) {
    const { wif } = JSON.parse(body.toString())
    if (wif != null) assert.ok(isRemembered(wif))
  }
}
