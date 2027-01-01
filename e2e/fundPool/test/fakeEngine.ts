// A fake engine: an HTTP server on loopback with its own private run files, so
// the service's real client and file checks run against it.
//
// It keeps the chain apart from each wallet's view of it. A payment changes the
// chain at once. A view changes only at that wallet's next poll, which the test
// makes, holds back or fails. What the plugins sign with (a sequence, a nonce,
// a block) follows their code: when each value moves, and what a resync or a
// restart does to it. The chain refuses what the real one would.

import { createHash, randomUUID } from 'node:crypto'
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'

import type { Clock } from '../engineClient'
import { signCoins, signCosmos, signStellar, signXrp } from './signPayment'

/** The routes the service may use. A call to any other one fails the test. */
export const FAKE_ROUTES = {
  touch: 'POST /account/{sessionId}/touch',
  resync: 'POST /account/{sessionId}/wallet/resync-blockchain',
  currencyWallets: 'GET /account/{sessionId}/currency-wallets',
  wallet: 'GET /account/{sessionId}/wallet',
  walletTokens: 'GET /account/{sessionId}/wallet/tokens',
  balanceMap: 'GET /account/{sessionId}/wallet/balance-map',
  getAddresses: 'GET /account/{sessionId}/wallet/get-addresses',
  getNumTransactions: 'GET /account/{sessionId}/wallet/get-num-transactions',
  getTransactions: 'GET /account/{sessionId}/wallet/get-transactions',
  ratesQuery: 'POST /rates/query',
  getMaxSpendable: 'POST /account/{sessionId}/wallet/get-max-spendable',
  makeSpend: 'POST /account/{sessionId}/wallet/make-spend',
  sweepPrivateKeys: 'POST /account/{sessionId}/wallet/sweep-private-keys',
  signTx: 'POST /account/{sessionId}/sign-tx/{objectId}',
  broadcastTx: 'POST /account/{sessionId}/broadcast-tx/{objectId}',
  saveTx: 'POST /account/{sessionId}/save-tx/{objectId}',
  createCurrencyWallet: 'POST /account/{sessionId}/create-currency-wallet',
  renameWallet: 'POST /account/{sessionId}/wallet/rename-wallet',
  changeWalletStates: 'POST /account/{sessionId}/change-wallet-states',
  changeEnabledTokenIds:
    'POST /account/{sessionId}/wallet/change-enabled-token-ids',
  getRawPrivateKey: 'GET /account/{sessionId}/get-raw-private-key'
}
export type FakeRoute = keyof typeof FAKE_ROUTES

const COINS = new Set(['litecoin', 'dogecoin', 'bitcoin', 'cardano'])
const COSMOS = new Set(['cosmoshub', 'osmosis', 'thorchainrune'])
/** The Cosmos chains whose `makeSpend` has the node simulate the payment. */
const SIMULATES = new Set(['cosmoshub', 'osmosis'])
const NUMBERED = new Set(['base', 'ripple', 'stellar', ...COSMOS])
/** The chains whose txid is a hash of the payment and the block it names. */
const REPEATS = new Set(['algorand', 'tron'])
/**
 * The plugins with a maximum of their own. For every other one core tries
 * amounts, and takes any error at all for too much.
 */
const HAS_MAXIMUM = new Set(['algorand', 'base', 'ripple', 'solana', 'tron'])
/** The chains whose plugin refuses a token that its receiver never accepted. */
const TOKEN_REFUSALS: Record<string, string> = {
  algorand: 'Algorand: recipient must optin asset',
  ripple: 'Recipient has not set up trust line'
}
/** The smallest payment that the nodes of a chain with coins take. */
const DUST: Record<string, bigint> = {
  bitcoin: BigInt(546),
  dogecoin: BigInt(1000000),
  litecoin: BigInt(5460)
}
/** Cardano's library builds no smaller output for an address like Edge's. */
const MIN_CARDANO = BigInt(969750)
/** The smallest change that they take, to an address like Edge's wrapped ones. */
const LEAST_CHANGE: Record<string, bigint> = {
  bitcoin: BigInt(540),
  dogecoin: BigInt(1000000),
  litecoin: BigInt(5400)
}
/** What a payment of Bitcoin's kind weighs, as its plugin counts it. */
const OUTPUT_BYTES = 32
const bytesOf = (coins: number): number => 11 + 91 * coins + OUTPUT_BYTES
/** Solana's nodes open no account with less, which its plugin does not say. */
const MIN_SOLANA = BigInt(890880)
/** The plugins that refuse to sign a payment too small to open an account. */
const CHECKS_RECEIVER = new Set(['algorand', 'ripple', 'stellar'])
/** The plugins that pay no token's fee out of what the account must keep. */
const KEEPS_RESERVE = new Set(['algorand', 'solana'])
const EARLY_TXID = new Set([
  'base',
  'ripple',
  'litecoin',
  'dogecoin',
  'bitcoin'
])

const DECIMALS: Record<string, number> = {
  algorand: 6,
  base: 18,
  cardano: 6,
  cosmoshub: 6,
  osmosis: 6,
  ripple: 6,
  solana: 9,
  stellar: 7,
  tron: 6
}

/** What the UTXO plugins keep beside a seed they import. */
export const IMPORT_FORMATS: Record<string, any> = {
  bitcoin: { format: 'bip49', coinType: 0 },
  dogecoin: { format: 'bip44', coinType: 3 },
  litecoin: { format: 'bip49', coinType: 2 }
}

/** The first number of an account, as large as each chain's own are. */
const FIRST_NUMBER: Record<string, bigint> = {
  ripple: BigInt(7000001),
  stellar: BigInt('123456789013')
}

type TokenId = string | null

const hash = (...parts: unknown[]): string =>
  createHash('sha256')
    .update(JSON.stringify(parts.map(String)))
    .digest('hex')

/** An error in the engine's envelope. */
export class FakeError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message)
  }
}

const internal = (message: string): FakeError =>
  new FakeError(500, 'INTERNAL_ERROR', message)
const insufficient = (): FakeError =>
  new FakeError(422, 'INSUFFICIENT_FUNDS', 'Insufficient funds')

export interface ChainTx {
  txid: string
  from: string
  to: string
  tokenId: TokenId
  amount: bigint
  fee: bigint
  number?: bigint
  /** The last height that takes it. */
  expires?: number
  /** The coins it spends, and the one it gives back. */
  coins: string[]
  memo: string
  /** 0 until it is in a block. */
  height: number
  at: number
}

interface Coin {
  owner: string
  value: bigint
}

export class FakeChain {
  height = 1000
  fee: bigint
  /** What the plugin leaves in an account. */
  reserve = BigInt(0)
  /** With its nodes down no poll does anything, and no node takes a payment. */
  down = false
  /** Its nodes answer, and it makes no block. */
  stalled = false
  /** Answers a payment it already has with its txid, instead of refusing it. */
  answersRepeats = false
  txs: ChainTx[] = []
  readonly coins = new Map<string, Coin>()
  private readonly spentCoins = new Map<string, Coin>()
  private readonly balances = new Map<string, bigint>()
  private readonly numbers = new Map<string, bigint>()
  private readonly dropped = new Map<string, ChainTx>()

  constructor(readonly pluginId: string, private readonly now: () => number) {
    this.fee = BigInt(1000)
    // Cardano counts slots, by the second:
    if (pluginId === 'cardano') this.height = 100000
  }

  get hasCoins(): boolean {
    return COINS.has(this.pluginId)
  }

  balance(address: string, tokenId: TokenId = null): bigint {
    if (this.hasCoins && tokenId == null) {
      let sum = BigInt(0)
      for (const coin of this.coins.values()) {
        if (isOf(address, coin.owner)) sum += coin.value
      }
      return sum
    }
    return this.balances.get(`${address} ${tokenId ?? ''}`) ?? BigInt(0)
  }

  /** Whether an address has a token, or once said that it takes it. */
  accepts(address: string, tokenId: string): boolean {
    return this.balances.has(`${address} ${tokenId}`)
  }

  tokensOf(address: string): string[] {
    return [...this.balances]
      .map(([key, amount]) => ({ parts: key.split(' '), amount }))
      .filter(
        ({ parts, amount }) =>
          parts[0] === address && parts[1] !== '' && amount > BigInt(0)
      )
      .map(({ parts }) => parts[1])
  }

  add(address: string, tokenId: TokenId, amount: bigint, coin?: string): void {
    if (this.hasCoins && tokenId == null) {
      if (amount > BigInt(0)) {
        this.coins.set(coin ?? `${hash('coin', randomUUID())}:0`, {
          owner: address,
          value: amount
        })
      }
      return
    }
    const key = `${address} ${tokenId ?? ''}`
    this.balances.set(key, (this.balances.get(key) ?? BigInt(0)) + amount)
  }

  /** The number that the chain takes next from an address. */
  next(address: string): bigint {
    return this.numbers.get(address) ?? FIRST_NUMBER[this.pluginId] ?? BigInt(0)
  }

  /** What a node answers for it: on Cosmos, only a block moves it. */
  shownNumber(address: string): bigint {
    const waiting = COSMOS.has(this.pluginId)
      ? this.txs.filter(tx => tx.from === address && tx.height === 0).length
      : 0
    return this.next(address) - BigInt(waiting)
  }

  /** Takes a payment, or throws why it does not. */
  accept(tx: ChainTx): string {
    if (this.down) throw new Error('fetch failed')
    if (this.txs.some(({ txid }) => txid === tx.txid)) {
      if (this.answersRepeats) return tx.txid
      throw new Error('The transaction is known already')
    }
    if (tx.number != null && tx.number !== this.next(tx.from)) {
      throw new Error('The number is not the next one')
    }
    if (tx.expires != null && tx.expires < this.height) {
      throw new Error('The transaction is past its last block')
    }
    if (tx.amount < (DUST[this.pluginId] ?? BigInt(0))) {
      throw new Error('Blockbook Error: -26: dust')
    }
    if (
      this.pluginId === 'solana' &&
      tx.tokenId == null &&
      tx.amount < MIN_SOLANA &&
      this.balance(tx.to) === BigInt(0)
    ) {
      throw new Error('Transaction failed: {"InsufficientFundsForRent":{}}')
    }
    let change = BigInt(0)
    if (this.hasCoins && tx.tokenId == null) {
      for (const id of tx.coins) {
        const coin = this.coins.get(id)
        if (coin == null) throw new Error('A coin is spent already')
        this.spentCoins.set(id, coin)
        change += coin.value
      }
      change -= tx.amount + tx.fee
      if (change > 0 && change < (LEAST_CHANGE[this.pluginId] ?? BigInt(0))) {
        throw new Error('Blockbook Error: -26: dust')
      }
    } else {
      const coin = tx.tokenId == null ? tx.amount + tx.fee : tx.fee
      if (
        this.balance(tx.from) < coin ||
        this.balance(tx.from, tx.tokenId) < tx.amount
      ) {
        throw new Error('The balance is too low')
      }
    }
    if (this.hasCoins && tx.tokenId == null) {
      for (const id of tx.coins) this.coins.delete(id)
      this.add(tx.from, null, change, `${tx.txid}:1`)
    } else {
      this.add(tx.from, tx.tokenId, -tx.amount)
      this.add(tx.from, null, -tx.fee)
    }
    this.add(tx.to, tx.tokenId, tx.amount, `${tx.txid}:0`)
    if (tx.number != null) this.numbers.set(tx.from, tx.number + BigInt(1))
    this.txs.push(tx)
    return tx.txid
  }

  /** A block: every payment taken so far is confirmed. */
  mine(blocks = 1): void {
    if (this.down || this.stalled) return
    this.height += blocks
    for (const tx of this.txs) if (tx.height === 0) tx.height = this.height
  }

  /** Forgets a payment it took, as a chain drops one from its pool. */
  drop(txid: string): void {
    const tx = this.txs.find(item => item.txid === txid)
    if (tx == null) throw new Error('No payment to drop')
    this.txs = this.txs.filter(item => item !== tx)
    this.dropped.set(txid, tx)
    if (this.hasCoins) {
      for (const n of [0, 1]) this.coins.delete(`${txid}:${n}`)
      for (const id of tx.coins) {
        const coin = this.spentCoins.get(id)
        if (coin != null) this.coins.set(id, coin)
      }
      return
    }
    this.add(tx.from, tx.tokenId, tx.amount)
    this.add(tx.from, null, tx.fee)
    this.add(tx.to, tx.tokenId, -tx.amount)
    if (tx.number != null && tx.number < this.next(tx.from)) {
      this.numbers.set(tx.from, tx.number)
    }
  }

  /** Gives it a dropped payment again, as a node that kept it does. */
  sendAgain(txid: string): string {
    const tx = this.dropped.get(txid)
    if (tx == null) throw new Error('No payment was dropped')
    return this.accept({ ...tx, height: 0 })
  }

  /** A payment by somebody else: a lane, or a person by hand. */
  pay(opts: {
    from: string
    to: string
    amount: bigint
    tokenId?: TokenId
  }): string {
    const { from, to, amount, tokenId = null } = opts
    const coins = [...this.coins]
      .filter(([, coin]) => isOf(from, coin.owner))
      .map(([id]) => id)
    return this.accept({
      txid: hash('by hand', randomUUID()),
      from,
      to,
      tokenId,
      amount,
      fee: this.fee,
      number: NUMBERED.has(this.pluginId) ? this.next(from) : undefined,
      coins,
      memo: '',
      height: 0,
      at: this.now()
    })
  }
}

export type PollKind = 'balance' | 'height' | 'number'

/** A wallet, and what its plugin knows of the chain. */
export interface FakeWallet {
  id: string
  type: string
  pluginId: string
  /** Null when its creation failed before it had one. */
  name: string | null
  /** Its first address. */
  address: string
  /**
   * The one it gives now. A UTXO plugin gives the next one as soon as the
   * wallet shows a payment to the last.
   */
  freshAddress: string
  keys: Record<string, string>
  archived: boolean
  /** Whether its engine has started since the sign-in. */
  loaded: boolean
  enabledTokenIds: string[]
  detectedTokenIds: string[]
  /** The polls that do not run. */
  held: Set<PollKind>
  /**
   * Its servers tell it of no more payments, or of no more blocks either, as
   * can happen to a UTXO plugin. It shows what it had and says that it is
   * synced, until a resync.
   */
  frozen: 'no' | 'payments' | 'all'
  /** Balance polls still needed before it is synced. */
  slowPolls: number
  ratio: number
  balances: Map<TokenId, bigint>
  coins: Map<string, bigint>
  usedCoins: Set<string>
  txs: ChainTx[]
  /** Saved by `save-tx`, and not seen on the chain yet. */
  savedTxs: ChainTx[]
  /** The height it shows, which outlives a resync and a restart. */
  height: number
  /** The height, slot or round it signs with. */
  signHeight: number
  /** Cardano's fee settings, which it reads apart from the slot. */
  paramsRead: boolean
  number: bigint
  /** Base's own copy on the disk. */
  savedNumber: bigint
  /** Cosmos counts a broadcast from here, once it is saved. */
  numberAtBroadcast?: bigint
  /** The addresses whose fee is known, so that no node is asked. */
  feeCache: Set<string>
  /** Base's last maximum. A payment of just that has the maximum's fee. */
  lastMaximum?: bigint
  /** A poll that sees the next broadcast before that has answered. */
  pollsInBroadcast: boolean
  /** Its signed payments are in a form nobody can read. */
  garbled: boolean
}

/** What Base's maximum leaves for the fee: a `high` one, and not a payment's. */
export const highFee = (fee: bigint): bigint => (fee * BigInt(7)) / BigInt(5)

/** What XRP's plugin leaves behind. The fee comes out of the reserve. */
const keptXrp = (fee: bigint, reserve: bigint): bigint =>
  reserve > fee ? reserve : fee

/** A wallet's coins as the UTXO plugins pick them: confirmed, then largest. */
function inOrder(
  chain: FakeChain,
  wallet: FakeWallet
): Array<[id: string, value: bigint]> {
  const waiting = new Set(
    chain.txs.filter(({ height }) => height === 0).map(({ txid }) => txid)
  )
  const isWaiting = ([id]: [string, bigint]): boolean =>
    waiting.has(id.split(':')[0])
  const coins = [...wallet.coins].sort(([, a], [, b]) => Number(b - a))
  return [...coins.filter(coin => !isWaiting(coin)), ...coins.filter(isWaiting)]
}

interface Handle {
  objectId: string
  wallet: FakeWallet
  tx: ChainTx
  signed: boolean
  signedTx: string
  sentTxid?: string
  busy: boolean
}

/** What a route does instead of its work, once. */
export type Fault =
  | { how: 'refuse'; status: number; code: string; message: string }
  | { how: 'answer'; body: unknown }
  /** Does its work, and then answers an error. */
  | { how: 'work, then fail'; status: number; code: string; message: string }
  /** Does its work, and never answers. */
  | { how: 'work, then hang' }
  | { how: 'hang' }
  /** Waits this long, and then does its work and answers. */
  | { how: 'slow'; ms: number }
  /** Does its work, and answers this long after it. */
  | { how: 'work, then slow'; ms: number }

/** How long core takes to write the wallet states, unless a test says so. */
const WRITE_MS = 10

interface Call {
  route: FakeRoute
  query: Record<string, string>
  body: any
}

export class FakeEngine {
  readonly chains = new Map<string, FakeChain>()
  readonly wallets = new Map<string, FakeWallet>()
  readonly calls: Call[] = []
  /** Told of each call before it is answered. */
  onCall: (route: FakeRoute) => void = () => {}
  /** Calls to anything but the allowed routes. */
  readonly strays: string[] = []
  /** USD for one display unit, by `pluginId` or `pluginId tokenId`. */
  readonly rates = new Map<string, unknown>()
  readonly unavailableRates = new Set<string>()
  /** The codes and decimals of tokens, by `pluginId tokenId`. */
  readonly tokens = new Map<string, { code: string; decimals: number }>()
  /** What each private key of a sweep holds, by its address. */
  readonly paperKeys = new Map<string, string>()
  /** Builds with the plugin's own fee, whatever fee it is told. */
  ignoresFeeRate = false
  /** How long each call takes, one after another. Zero for all at once. */
  callMs = 0
  token = randomUUID()
  sessionId = randomUUID()

  /** How long core takes for the next changes of wallet states. */
  readonly writes: number[] = []

  private lastCall = Promise.resolve()
  /** The wallets whose state was ever changed. Core has none for the others. */
  private readonly withState = new Set<string>()
  private readonly server: Server
  private readonly faults = new Map<FakeRoute, Fault[]>()
  private readonly handles = new Map<string, Handle>()
  private readonly onPark: (callId: string, parked: boolean) => void

  constructor(
    readonly opts: {
      runDir: string
      clock: Clock
      /** Told of each call that waits with nothing left to do. */
      onPark?: (callId: string, parked: boolean) => void
    }
  ) {
    this.onPark = opts.onPark ?? (() => {})
    this.server = createServer((request, response) => {
      this.answer(request).then(
        answer => {
          if (answer == null) return
          response.writeHead(answer.status, {
            'content-type': 'application/json'
          })
          response.end(
            answer.body === undefined ? '' : JSON.stringify(answer.body)
          )
        },
        (error: unknown) => {
          response.writeHead(500)
          response.end(String(error))
        }
      )
    })
  }

  private readonly now = (): number => this.opts.clock.now().getTime()

  // -------------------------------------------------------------------------
  // The test's side

  async start(): Promise<void> {
    await new Promise<void>(resolve => {
      this.server.listen(0, '127.0.0.1', resolve)
    })
    mkdirSync(this.opts.runDir, { recursive: true, mode: 0o700 })
    this.writeRunFiles()
  }

  /** Stops, and fails when the service called what it must not. */
  async stop(): Promise<void> {
    this.server.closeAllConnections()
    await new Promise<void>(resolve => {
      this.server.close(() => {
        resolve()
      })
    })
    if (this.strays.length > 0) {
      throw new Error(`Calls outside the list: ${this.strays.join(', ')}`)
    }
  }

  writeRunFiles(): void {
    const { port } = this.server.address() as AddressInfo
    this.writeRunFile('engine.json', {
      pid: process.pid,
      tcpPort: port,
      tcpToken: this.token
    })
    this.writeRunFile('session.json', {
      sessionId: this.sessionId,
      updatedAt: new Date(this.now()).toISOString()
    })
  }

  writeRunFile(name: string, value: unknown): void {
    const path = join(this.opts.runDir, name)
    writeFileSync(path, JSON.stringify(value), { mode: 0o600 })
    chmodSync(path, 0o600)
  }

  /** The engine again, as another process: new credentials and no handles. */
  restart(): void {
    this.token = randomUUID()
    this.sessionId = randomUUID()
    this.handles.clear()
    this.writeRunFiles()
    for (const wallet of this.wallets.values()) {
      const { pluginId } = wallet
      wallet.ratio = 0
      wallet.numberAtBroadcast = undefined
      wallet.feeCache.clear()
      if (pluginId === 'base') wallet.number = wallet.savedNumber
      if (pluginId === 'ripple' || COSMOS.has(pluginId)) {
        wallet.number = BigInt(0)
      }
      if (['algorand', 'cardano', 'tron'].includes(pluginId)) {
        wallet.signHeight = 0
      }
      if (pluginId === 'cardano') {
        wallet.usedCoins.clear()
        wallet.paramsRead = false
      }
    }
  }

  chain(pluginId: string): FakeChain {
    let chain = this.chains.get(pluginId)
    if (chain == null) {
      chain = new FakeChain(pluginId, this.now)
      this.chains.set(pluginId, chain)
      if (!this.rates.has(pluginId)) this.rates.set(pluginId, 1)
    }
    return chain
  }

  wallet(id: string): FakeWallet {
    const wallet = this.wallets.get(id)
    if (wallet == null) throw new Error(`The fake has no wallet ${id}`)
    return wallet
  }

  addWallet(opts: {
    id: string
    pluginId: string
    address?: string
    name?: string
    keys?: Record<string, string>
    enabledTokenIds?: string[]
  }): FakeWallet {
    const { id, pluginId } = opts
    this.chain(pluginId)
    const wallet: FakeWallet = {
      id,
      type: `wallet:${pluginId}`,
      pluginId,
      name: opts.name ?? id,
      address: opts.address ?? `${id}Address`,
      freshAddress: opts.address ?? `${id}Address`,
      keys: opts.keys ?? { [`${pluginId}Key`]: hash('key', id) },
      archived: false,
      loaded: true,
      enabledTokenIds: opts.enabledTokenIds ?? [],
      detectedTokenIds: [],
      held: new Set(),
      frozen: 'no',
      slowPolls: 0,
      ratio: 0,
      balances: new Map(),
      coins: new Map(),
      usedCoins: new Set(),
      txs: [],
      savedTxs: [],
      height: 0,
      signHeight: 0,
      paramsRead: false,
      number: BigInt(0),
      savedNumber: BigInt(0),
      feeCache: new Set(),
      pollsInBroadcast: false,
      garbled: false
    }
    this.wallets.set(id, wallet)
    return wallet
  }

  /** The wallets whose engines are running. */
  get running(): number {
    return [...this.wallets.values()].filter(wallet => !wallet.archived).length
  }

  /** Has the next calls of a route go wrong, one fault a call. */
  next(route: FakeRoute, ...faults: Fault[]): void {
    this.faults.set(route, [...(this.faults.get(route) ?? []), ...faults])
  }

  clearFaults(): void {
    this.faults.clear()
  }

  count(route: FakeRoute): number {
    return this.calls.filter(call => call.route === route).length
  }

  /** A wallet reads the chain, but for the polls it is held back from. */
  poll(wallet: FakeWallet, kinds?: PollKind[]): void {
    this.beginPoll(wallet, kinds)()
  }

  /** The same, with its answer read now and put in place later. */
  beginPoll(
    wallet: FakeWallet,
    kinds: PollKind[] = ['height', 'balance', 'number']
  ): () => void {
    const chain = this.chain(wallet.pluginId)
    if (chain.down || wallet.archived || !wallet.loaded) return () => {}
    const { pluginId, address } = wallet
    const does = (kind: PollKind): boolean =>
      kinds.includes(kind) &&
      !wallet.held.has(kind) &&
      wallet.frozen !== 'all' &&
      !(kind === 'balance' && wallet.frozen === 'payments')
    const number = chain.shownNumber(address)
    const { height } = chain
    const txs = chain.txs.filter(
      ({ from, to }) => isOf(address, from) || isOf(address, to)
    )
    const balances = new Map<TokenId, bigint>(
      [null, ...wallet.enabledTokenIds].map(id => [
        id,
        chain.balance(address, id)
      ])
    )
    const coins = new Map(
      [...chain.coins]
        .filter(([, coin]) => isOf(address, coin.owner))
        .map(([id, coin]) => [id, coin.value])
    )
    const detected = chain
      .tokensOf(address)
      .filter(id => !wallet.enabledTokenIds.includes(id))

    return () => {
      if (does('height')) {
        wallet.height = height
        if (pluginId !== 'algorand') wallet.signHeight = height
      }
      if (does('balance')) {
        if (wallet.slowPolls > 0) {
          wallet.slowPolls -= 1
          wallet.ratio = 0.999
        } else {
          wallet.ratio = 1
          wallet.balances = balances
          wallet.coins = coins
          wallet.detectedTokenIds = detected
          wallet.txs = txs.map(tx => ({ ...tx }))
          if (chain.hasCoins && pluginId !== 'cardano') {
            let used = 0
            while (txs.some(({ to }) => to === nthAddress(address, used))) {
              used += 1
            }
            wallet.freshAddress = nthAddress(address, used)
          }
          wallet.savedTxs = wallet.savedTxs.filter(
            saved => !txs.some(tx => tx.txid === saved.txid)
          )
          if (pluginId === 'ripple' || pluginId === 'stellar') {
            wallet.number = number
          }
        }
      }
      if (does('number')) {
        if (pluginId === 'algorand') wallet.signHeight = height
        wallet.paramsRead = true
        if (pluginId === 'base') wallet.savedNumber = number
        if (pluginId === 'base' || COSMOS.has(pluginId)) {
          wallet.number = number
        }
      }
    }
  }

  pollAll(): void {
    for (const wallet of this.wallets.values()) this.poll(wallet)
  }

  // -------------------------------------------------------------------------
  // The engine's side

  private async answer(
    request: IncomingMessage
  ): Promise<{ status: number; body: unknown } | undefined> {
    const parts: Buffer[] = []
    for await (const part of request) parts.push(part)
    const url = new URL(request.url ?? '/', 'http://127.0.0.1')
    const failed = (error: FakeError): { status: number; body: unknown } => ({
      status: error.status,
      body: {
        error: {
          code: error.code,
          message: error.message,
          status: error.status
        }
      }
    })
    const match = this.match(request.method ?? '', url.pathname)
    if (match == null) {
      this.strays.push(
        `${request.method} ${url.pathname.replace(
          this.sessionId,
          '{sessionId}'
        )}`
      )
      return failed(new FakeError(404, 'NOT_FOUND', 'No route'))
    }
    const { route, sessionId, objectId } = match
    if (request.headers['x-edge-token'] !== this.token) {
      return failed(new FakeError(401, 'UNAUTHORIZED', 'A token is required'))
    }
    if (sessionId != null && sessionId !== this.sessionId) {
      return failed(
        new FakeError(401, 'INVALID_SESSION', `No session ${sessionId}`)
      )
    }
    const text = Buffer.concat(parts).toString('utf8')
    const body = text === '' ? undefined : JSON.parse(text)
    const query = Object.fromEntries(url.searchParams)
    this.calls.push({ route, query, body })
    this.onCall(route)

    const callId = String(request.headers['x-test-call'])
    const wait = async (ms: number): Promise<void> => {
      this.onPark(callId, true)
      await new Promise<void>(resolve => {
        this.opts.clock.after(ms, resolve)
      })
      this.onPark(callId, false)
    }
    const work = async (): Promise<{ status: number; body: unknown }> => {
      try {
        if (route === 'changeWalletStates') {
          await this.changeStates(body.walletStates, wait)
          return { status: 200, body: undefined }
        }
        return {
          status: 200,
          body: this.work(route, { ...query, ...body }, objectId ?? '')
        }
      } catch (error) {
        if (error instanceof FakeError) return failed(error)
        throw error
      }
    }
    if (this.callMs > 0) {
      this.onPark(callId, true)
      const turn = this.lastCall.then(async () => {
        await wait(this.callMs)
      })
      this.lastCall = turn
      await turn
    }
    const fault = this.faults.get(route)?.shift()
    switch (fault?.how) {
      case undefined:
        return await work()
      case 'refuse':
        return failed(new FakeError(fault.status, fault.code, fault.message))
      case 'answer':
        return { status: 200, body: fault.body }
      case 'work, then fail': {
        const done = await work()
        // The engine forgets that it sent it, so the next try sends the same
        // bytes again:
        const handle = this.handles.get(objectId ?? '')
        if (handle != null) handle.sentTxid = undefined
        return done.status === 200
          ? failed(new FakeError(fault.status, fault.code, fault.message))
          : done
      }
      case 'work, then hang':
        await work()
        this.onPark(callId, true)
        return
      case 'hang':
        this.onPark(callId, true)
        return
      case 'slow': {
        const handle = this.handles.get(objectId ?? '')
        if (handle != null) handle.busy = true
        await wait(fault.ms)
        if (handle != null) handle.busy = false
        return await work()
      }
      case 'work, then slow': {
        const done = await work()
        await wait(fault.ms)
        return done
      }
    }
  }

  private match(
    method: string,
    path: string
  ): { route: FakeRoute; sessionId?: string; objectId?: string } | undefined {
    for (const [route, template] of Object.entries(FAKE_ROUTES)) {
      const [wanted, form] = template.split(' ')
      const names: string[] = []
      const pattern = form.replace(/\{(\w+)\}/g, (_, name: string) => {
        names.push(name)
        return '([^/]+)'
      })
      const found = new RegExp(`^${pattern}$`).exec(path)
      if (found == null || wanted !== method) continue
      const values = Object.fromEntries(
        names.map((name, i) => [name, decodeURIComponent(found[i + 1])])
      )
      return { route: route as FakeRoute, ...values }
    }
  }

  /** The real one takes any unique beginning of an id, and so does this. */
  private find(walletId: string): FakeWallet {
    const wallet =
      this.wallets.get(walletId) ??
      [...this.wallets.values()].find(({ id }) => id.startsWith(walletId))
    if (wallet == null || wallet.archived || !wallet.loaded) {
      throw new FakeError(404, 'WALLET_NOT_FOUND', 'No such wallet')
    }
    return wallet
  }

  private work(
    route: Exclude<FakeRoute, 'changeWalletStates'>,
    input: any,
    objectId: string
  ): unknown {
    switch (route) {
      case 'touch':
        return { sessionId: this.sessionId }
      case 'resync': {
        const wallet = this.find(input.walletId)
        wallet.ratio = 0
        wallet.frozen = 'no'
        wallet.balances = new Map()
        wallet.txs = []
        wallet.savedTxs = []
        wallet.freshAddress = wallet.address
        // The UTXO plugins forget all of it, and Cardano's keeps what it spent:
        if (wallet.pluginId !== 'cardano') wallet.usedCoins.clear()
        if (wallet.pluginId === 'ripple') wallet.signHeight = 0
        if (wallet.pluginId === 'base') wallet.number = BigInt(0)
        return undefined
      }
      case 'currencyWallets': {
        const active = [...this.wallets.values()].filter(
          wallet => !wallet.archived
        )
        return {
          currencyWallets: active
            .filter(({ loaded }) => loaded)
            .map(wallet => this.summary(wallet)),
          unloadedWallets: active
            .filter(({ loaded }) => !loaded)
            .map(({ id, type, pluginId }) => ({
              walletId: id,
              walletType: type,
              pluginId,
              pluginRegistered: true,
              pluginHasLoadedWallet: false
            }))
        }
      }
      case 'wallet': {
        const wallet = this.find(input.walletId)
        return {
          ...this.summary(wallet),
          denominations: [
            { name: 'small', multiplier: '1' },
            {
              name: codeOf(wallet.pluginId),
              multiplier: '1' + '0'.repeat(DECIMALS[wallet.pluginId] ?? 8)
            }
          ],
          walletSettings: {}
        }
      }
      case 'walletTokens': {
        const wallet = this.find(input.walletId)
        const { pluginId, enabledTokenIds, detectedTokenIds } = wallet
        const allTokens = Object.fromEntries(
          [...this.tokens]
            .map(([key, token]) => ({ parts: key.split(' '), token }))
            .filter(({ parts }) => parts[0] === pluginId)
            .map(({ parts, token }) => [
              parts[1],
              {
                currencyCode: token.code,
                denominations: [
                  {
                    name: token.code,
                    multiplier: '1' + '0'.repeat(token.decimals)
                  }
                ]
              }
            ])
        )
        return {
          allTokens,
          customTokens: {},
          enabledTokenIds,
          detectedTokenIds
        }
      }
      case 'balanceMap': {
        const wallet = this.find(input.walletId)
        return {
          balances: [null, ...wallet.enabledTokenIds].map(tokenId => ({
            tokenId,
            currencyCode: codeOf(wallet.pluginId),
            nativeAmount: this.seen(wallet, tokenId).toString(),
            displayAmount: this.display(wallet, tokenId),
            unknownToken: false
          }))
        }
      }
      case 'getAddresses':
        return {
          addresses: [
            {
              addressType: 'publicAddress',
              publicAddress: this.find(input.walletId).freshAddress
            }
          ]
        }
      case 'getNumTransactions':
        return { numTransactions: this.history(input).length }
      case 'getTransactions': {
        const all = this.history(input)
        const offset = Number(input.offset ?? 0)
        const limit = Number(input.limit ?? 99)
        return {
          transactions: all.slice(offset, offset + limit),
          total: all.length,
          isoFiat: 'iso:USD',
          unpricedCount: 0
        }
      }
      case 'ratesQuery':
        return {
          crypto: input.crypto.map((asset: any) => {
            const key =
              asset.tokenId == null
                ? asset.pluginId
                : `${asset.pluginId} ${asset.tokenId}`
            const unavailable = this.unavailableRates.has(key)
            return {
              ...asset,
              date: new Date(this.now()).toISOString(),
              rate: unavailable ? 0 : this.rates.get(key) ?? 0,
              unavailable
            }
          }),
          fiat: []
        }
      case 'getMaxSpendable': {
        const wallet = this.find(input.walletId)
        const most = HAS_MAXIMUM.has(wallet.pluginId)
          ? this.ownMaximum(wallet, input.spendInfo)
          : this.searchMaximum(wallet, input.spendInfo)
        return { nativeAmount: most.toString() }
      }
      case 'makeSpend':
        return this.stage(
          ...this.compose(this.find(input.walletId), input.spendInfo)
        )
      case 'sweepPrivateKeys':
        return this.sweep(this.find(input.walletId), input.spendInfo)
      case 'signTx':
        return this.sign(this.handle(objectId))
      case 'broadcastTx':
        return this.broadcast(this.handle(objectId))
      case 'saveTx':
        return this.save(this.handle(objectId))
      case 'createCurrencyWallet':
        return this.summary(this.create(input))
      case 'renameWallet':
        this.find(input.walletId).name = input.name
        return undefined
      case 'changeEnabledTokenIds': {
        const wallet = this.find(input.walletId)
        wallet.enabledTokenIds = input.tokenIds
        wallet.detectedTokenIds = wallet.detectedTokenIds.filter(
          id => !wallet.enabledTokenIds.includes(id)
        )
        return { enabledTokenIds: wallet.enabledTokenIds }
      }
      case 'getRawPrivateKey':
        return this.find(input.walletId).keys
    }
  }

  /**
   * As core does it (`changeWalletStates` in its account-files.js): it takes
   * the states of all wallets as the call comes, writes its change, and then
   * puts them all back with that change. So of two calls that overlap, the one
   * that ends last undoes the other.
   */
  private async changeStates(
    changes: Record<string, { archived: boolean }>,
    wait: (ms: number) => Promise<void>
  ): Promise<void> {
    const states = new Map(
      [...this.wallets.values()].map(({ id, archived }) => [id, archived])
    )
    const changed = Object.entries(changes).filter(
      ([id, { archived }]) =>
        !this.withState.has(id) || this.wallet(id).archived !== archived
    )
    if (changed.length === 0) return
    for (const [id, { archived }] of changed) states.set(id, archived)
    await wait(this.writes.shift() ?? WRITE_MS)
    for (const [id] of changed) this.withState.add(id)
    for (const [id, archived] of states) {
      const wallet = this.wallet(id)
      if (wallet.archived && !archived) wallet.ratio = 0
      wallet.archived = archived
    }
  }

  private create(input: any): FakeWallet {
    const pluginId = String(input.walletType).replace(/^wallet:/, '')
    const { importText, name } = input
    // As the plugins keep them. The UTXO ones have one field for a seed, and
    // import it in one format only:
    const isSeed =
      String(importText).includes(' ') &&
      (!COINS.has(pluginId) || pluginId === 'cardano')
    const imported = {
      [`${pluginId}${isSeed ? 'Mnemonic' : 'Key'}`]: importText,
      ...IMPORT_FORMATS[pluginId]
    }
    const id = `${pluginId}-${randomUUID()}`
    return this.addWallet({
      id,
      pluginId,
      name,
      address:
        importText == null ? undefined : importedAddress(pluginId, importText),
      keys: importText == null ? undefined : imported
    })
  }

  private summary(wallet: FakeWallet): object {
    const { pluginId } = wallet
    return {
      walletId: wallet.id,
      id: wallet.id,
      type: wallet.type,
      name: wallet.name,
      pluginId,
      currencyCode: codeOf(pluginId),
      fiatCurrencyCode: 'iso:USD',
      blockHeight: wallet.height,
      syncStatus: { totalRatio: wallet.ratio },
      // Rounded, as the engine's is, so it says 100% too early:
      syncRatio: `${Math.round(wallet.ratio * 100)}%`,
      paused: false,
      created: null,
      enabledTokenIds: wallet.enabledTokenIds,
      detectedTokenIds: wallet.detectedTokenIds,
      unactivatedTokenIds: wallet.enabledTokenIds.filter(tokenId =>
        this.isRefused(pluginId, wallet.address, tokenId)
      )
    }
  }

  /** The same balance in display units; null for a token with no settings. */
  private display(wallet: FakeWallet, tokenId: TokenId): string | null {
    const { pluginId } = wallet
    const decimals =
      tokenId == null
        ? DECIMALS[pluginId] ?? 8
        : this.tokens.get(`${pluginId} ${tokenId}`)?.decimals
    if (decimals == null) return null
    const digits = this.seen(wallet, tokenId)
      .toString()
      .padStart(decimals + 1, '0')
    const whole = digits.slice(0, digits.length - decimals)
    const rest = digits.slice(digits.length - decimals).replace(/0+$/, '')
    return rest === '' ? whole : `${whole}.${rest}`
  }

  /** A balance as the wallet sees it. */
  private seen(wallet: FakeWallet, tokenId: TokenId): bigint {
    if (tokenId == null && this.chain(wallet.pluginId).hasCoins) {
      let sum = BigInt(0)
      for (const [id, value] of wallet.coins) {
        if (!wallet.usedCoins.has(id)) sum += value
      }
      return sum
    }
    return wallet.balances.get(tokenId) ?? BigInt(0)
  }

  /** A wallet's transactions of one asset, newest first. */
  private history(input: any): unknown[] {
    const wallet = this.find(input.walletId)
    const tokenId: TokenId = input.tokenId ?? null
    const since = input.startDate == null ? 0 : Date.parse(input.startDate)
    return [...wallet.txs, ...wallet.savedTxs]
      .filter(tx => {
        const isFee = tokenId == null && tx.from === wallet.address
        return (tx.tokenId === tokenId || isFee) && tx.at >= since
      })
      .sort((a, b) => b.at - a.at)
      .map(tx => ({
        txid: tx.txid,
        blockHeight: tx.height,
        // A chain with coins gives the change back to the first address:
        ourReceiveAddresses: [
          ...(isOf(wallet.address, tx.to) ? [tx.to] : []),
          ...(tx.from === wallet.address && tx.coins.length > 0
            ? [wallet.address]
            : [])
        ],
        date: tx.at / 1000,
        isSend: tx.from === wallet.address,
        nativeAmount: tx.amount.toString(),
        tokenId
      }))
  }

  /** Base takes no second spend while one is unconfirmed. */
  private checkPending(wallet: FakeWallet): void {
    if (wallet.pluginId !== 'base') return
    if (
      [...wallet.txs, ...wallet.savedTxs].some(
        tx => tx.from === wallet.address && tx.height === 0
      )
    ) {
      throw new FakeError(422, 'PENDING_FUNDS', 'Funds are still pending')
    }
  }

  /** The errors of a plugin that has not read what it builds with. */
  private checkUnread(wallet: FakeWallet): void {
    if (wallet.pluginId === 'algorand' && wallet.signHeight === 0) {
      throw internal(
        'The object contains empty or 0 values. First empty or 0 value encountered during encoding: lv'
      )
    }
    if (wallet.pluginId === 'cardano' && !wallet.paramsRead) {
      throw internal('No network params')
    }
  }

  /** As each plugin's `getMaxSpendable` does. */
  private ownMaximum(wallet: FakeWallet, spendInfo: any): bigint {
    const { pluginId } = wallet
    const { fee, reserve } = this.chain(pluginId)
    const tokenId: TokenId = spendInfo.tokenId ?? null
    const has = this.seen(wallet, tokenId)
    const check = (nativeAmount: string): void => {
      const [target] = spendInfo.spendTargets
      const spendTargets = [{ ...target, nativeAmount }]
      this.compose(wallet, { ...spendInfo, spendTargets })
    }
    if (pluginId === 'ripple') {
      const most = tokenId == null ? has - keptXrp(fee, reserve) : has
      if (most <= BigInt(0)) throw insufficient()
      return most
    }
    if (KEEPS_RESERVE.has(pluginId)) {
      check('1')
      return tokenId == null ? has - fee - reserve : has
    }
    if (tokenId != null) {
      check(has.toString())
      return has
    }
    const most = has - (pluginId === 'base' ? highFee(fee) : fee)
    if (pluginId !== 'base') return most > 0 ? most : BigInt(0)
    if (most < 0) {
      // It works out a fee of the layer below for an amount below zero:
      throw internal(
        `Cannot convert string to Uint8Array. toBytes only supports 0x-prefixed hex strings and this string was given: -0x${(-most).toString(
          16
        )}. If you wanted to convert string to utf8 bytes, use \`stringToBytes\``
      )
    }
    if (most === BigInt(0)) throw insufficient()
    wallet.lastMaximum = most
    return most
  }

  /** As core's `max-spend.js` does: no error is too much of an amount. */
  private searchMaximum(wallet: FakeWallet, spendInfo: any): bigint {
    const [target] = spendInfo.spendTargets
    let min = BigInt(0)
    let max = this.seen(wallet, spendInfo.tokenId ?? null) + BigInt(1)
    while (max - min > BigInt(1)) {
      const mid = min + (max - min) / BigInt(2)
      const nativeAmount = mid.toString()
      try {
        this.compose(wallet, {
          ...spendInfo,
          spendTargets: [{ ...target, nativeAmount }]
        })
        min = mid
      } catch {
        max = mid
      }
    }
    return min
  }

  /** What `makeSpend` builds, or the error it answers. */
  private compose(wallet: FakeWallet, spendInfo: any): [FakeWallet, ChainTx] {
    const { pluginId } = wallet
    const chain = this.chain(pluginId)
    const tokenId: TokenId = spendInfo.tokenId ?? null
    const [target] = spendInfo.spendTargets
    const amount = BigInt(target.nativeAmount)
    const to: string = target.publicAddress
    if (to.includes('invalid')) throw internal('Invalid address')
    // Every plugin looks at this first, whatever it has not read:
    if (this.seen(wallet, tokenId) < amount) throw insufficient()
    this.checkPending(wallet)
    this.checkUnread(wallet)
    // These ask a node, Stellar for every payment:
    const asksFee = COSMOS.has(pluginId) && !wallet.feeCache.has(to)
    if ((pluginId === 'stellar' || asksFee) && chain.down) {
      throw new FakeError(503, 'NETWORK_ERROR', 'fetch failed')
    }
    if (pluginId === 'cardano' && amount < MIN_CARDANO) {
      throw internal(
        `Value ${amount} less than the minimum UTXO value ${MIN_CARDANO}`
      )
    }
    if (asksFee && SIMULATES.has(pluginId)) {
      const number = signingNumber(wallet)
      const wanted = chain.next(wallet.address)
      if (number !== wanted) {
        throw internal(
          `Query failed with (6): rpc error: code = Unknown desc = account sequence mismatch, expected ${wanted}, got ${number}: incorrect account sequence`
        )
      }
    }
    if (asksFee) wallet.feeCache.add(to)
    const { reserve } = chain
    let { fee } = chain
    if (pluginId === 'base' && tokenId == null) {
      if (amount === wallet.lastMaximum) fee = highFee(fee)
      wallet.lastMaximum = undefined
    }
    const kept = pluginId === 'ripple' ? keptXrp(fee, reserve) : fee + reserve
    const coin =
      tokenId == null
        ? amount + kept
        : KEEPS_RESERVE.has(pluginId)
        ? fee + reserve
        : fee
    if (this.seen(wallet, null) < coin) throw insufficient()

    // The UTXO plugins take a fee for each byte, if they are told one:
    const { customNetworkFee, networkFeeOption } = spendInfo
    const feeRate =
      networkFeeOption === 'custom' && !this.ignoresFeeRate
        ? Number(customNetworkFee.satPerByte)
        : null
    const feeFor = (bytes: number): bigint =>
      BigInt(Math.ceil((feeRate ?? 0) * bytes))
    const coins: string[] = []
    let picked = BigInt(0)
    let least = coin
    for (const [id, value] of chain.hasCoins ? inOrder(chain, wallet) : []) {
      if (picked >= least) break
      if (wallet.usedCoins.has(id)) continue
      coins.push(id)
      picked += value
      if (feeRate != null) least = amount + feeFor(bytesOf(coins.length))
    }
    if (chain.hasCoins && picked < least) throw insufficient()
    const bytes = bytesOf(coins.length) + OUTPUT_BYTES
    if (feeRate != null) fee = feeFor(bytes)
    // Change that is not worth its own bytes goes into the fee:
    const change = chain.hasCoins ? picked - amount - fee : BigInt(0)
    const lost =
      pluginId === 'cardano'
        ? Number(MIN_CARDANO) - 1
        : (feeRate ?? Number(fee) / bytes) * OUTPUT_BYTES
    const isLost = Number(change) <= lost
    const tx: ChainTx = {
      txid: '',
      from: wallet.address,
      to,
      tokenId,
      amount,
      fee: isLost ? fee + change : fee,
      // XRP and Cosmos take the number only when they sign:
      number: NUMBERED.has(pluginId) ? signingNumber(wallet) : undefined,
      expires: pluginId === 'algorand' ? wallet.signHeight + 1000 : undefined,
      coins,
      memo: (spendInfo.memos ?? []).map((memo: any) => memo.value).join(),
      height: 0,
      at: this.now()
    }
    return [wallet, tx]
  }

  private sweep(wallet: FakeWallet, spendInfo: any): unknown {
    const chain = this.chain(wallet.pluginId)
    const from = this.paperKeys.get(spendInfo.privateKeys[0]) ?? ''
    const coins = [...chain.coins].filter(([, coin]) => coin.owner === from)
    if (coins.length === 0) throw internal('Private key has no funds')
    const whole = coins.reduce((sum, [, coin]) => sum + coin.value, BigInt(0))
    if (whole <= chain.fee) throw insufficient()
    return this.stage(wallet, {
      txid: '',
      from,
      to: wallet.address,
      tokenId: null,
      amount: whole - chain.fee,
      fee: chain.fee,
      coins: coins.map(([id]) => id),
      memo: '',
      height: 0,
      at: this.now()
    })
  }

  /** An address that is no wallet's here is its owner's business. */
  private isRefused(pluginId: string, to: string, tokenId: string): boolean {
    return (
      Object.hasOwn(TOKEN_REFUSALS, pluginId) &&
      [...this.wallets.values()].some(({ address }) => address === to) &&
      !this.chain(pluginId).accepts(to, tokenId)
    )
  }

  private stage(wallet: FakeWallet, tx: ChainTx): unknown {
    const objectId = `tx_${randomUUID()}`
    const handle: Handle = {
      objectId,
      wallet,
      tx,
      signed: false,
      signedTx: '',
      busy: false
    }
    this.handles.set(objectId, handle)
    return staged(handle)
  }

  private handle(objectId: string): Handle {
    const handle = this.handles.get(objectId)
    if (handle == null) {
      throw new FakeError(404, 'OBJECT_NOT_FOUND', 'No object handle')
    }
    if (handle.busy) {
      throw new FakeError(409, 'OBJECT_IN_USE', 'The handle is in use')
    }
    return handle
  }

  private sign(handle: Handle): unknown {
    const { wallet, tx } = handle
    const { pluginId } = wallet
    const { reserve } = this.chain(pluginId)
    if (
      tx.tokenId == null &&
      CHECKS_RECEIVER.has(pluginId) &&
      tx.amount + this.chain(pluginId).balance(tx.to) < reserve
    ) {
      throw internal(
        `Recipient address not activated. A minimum ${reserve} transfer is required to send funds to this address`
      )
    }
    if (tx.tokenId != null && this.isRefused(pluginId, tx.to, tx.tokenId)) {
      throw internal(TOKEN_REFUSALS[pluginId])
    }
    if (pluginId === 'solana') {
      if (this.chain(pluginId).down) {
        throw new FakeError(503, 'NETWORK_ERROR', 'fetch failed')
      }
      tx.memo = `blockhash ${randomUUID()}`
      tx.expires = this.chain(pluginId).height + 150
    }
    if (pluginId === 'ripple') {
      tx.number = wallet.number
      tx.expires = wallet.signHeight + 20
      const { signedTx } = signXrp(Number(tx.number), {
        token: tx.tokenId != null
      })
      handle.signedTx = signedTx
    } else if (pluginId === 'stellar') {
      handle.signedTx = signStellar(String(tx.number))
    } else if (COSMOS.has(pluginId)) {
      tx.number = signingNumber(wallet)
      handle.signedTx = signCosmos(Number(tx.number))
    } else if (COINS.has(pluginId) && pluginId !== 'cardano') {
      const sum = tx.coins.reduce(
        (all, id) => all + (wallet.coins.get(id) ?? BigInt(0)),
        BigInt(0)
      )
      handle.signedTx = signCoins(tx.coins, tx.amount, {
        change: sum - tx.amount - tx.fee
      })
    } else {
      handle.signedTx = hash('bytes', handle.objectId)
    }
    if (pluginId === 'cardano') tx.expires = wallet.signHeight + 7200
    if (pluginId === 'tron') tx.expires = wallet.signHeight + 100

    const { from, to, tokenId, amount, number, coins, memo } = tx
    tx.txid = REPEATS.has(pluginId)
      ? hash(from, to, tokenId, amount, memo, wallet.signHeight)
      : hash(from, to, tokenId, amount, memo, number, tx.expires, coins)
    handle.signed = true
    return staged(handle)
  }

  private broadcast(handle: Handle): unknown {
    const { wallet, tx } = handle
    if (!handle.signed) {
      throw new FakeError(400, 'BAD_REQUEST', 'It is not signed')
    }
    if (handle.sentTxid == null) {
      const chain = this.chain(wallet.pluginId)
      try {
        if (wallet.pluginId === 'tron' && tx.expires === 100) {
          throw new Error('It names no block')
        }
        tx.at = this.now()
        handle.sentTxid = chain.accept({ ...tx })
      } catch (error) {
        throw new FakeError(
          502,
          'BROADCAST_FAILED',
          `The transaction was signed but the broadcast failed: ${String(
            error
          )}`
        )
      }
      if (wallet.pollsInBroadcast) {
        wallet.pollsInBroadcast = false
        if (COSMOS.has(wallet.pluginId)) chain.mine()
        this.poll(wallet)
      }
      if (wallet.address === tx.from) {
        if (wallet.pluginId === 'stellar') wallet.number += BigInt(1)
        if (COSMOS.has(wallet.pluginId)) {
          wallet.numberAtBroadcast = wallet.number
        }
      }
    }
    return staged(handle)
  }

  private save(handle: Handle): unknown {
    const { wallet, tx, objectId, sentTxid } = handle
    if (sentTxid == null) {
      throw new FakeError(400, 'BAD_REQUEST', 'It was not broadcast')
    }
    this.handles.delete(objectId)
    for (const id of tx.coins) wallet.usedCoins.add(id)
    const change = `${sentTxid}:1`
    const coin = this.chain(wallet.pluginId).coins.get(change)
    if (coin?.owner === wallet.address) wallet.coins.set(change, coin.value)
    if (!wallet.txs.some(({ txid }) => txid === sentTxid)) {
      wallet.savedTxs.push({ ...tx, txid: sentTxid, height: 0 })
    }
    if (wallet.numberAtBroadcast != null) {
      wallet.number = wallet.numberAtBroadcast + BigInt(1)
      wallet.numberAtBroadcast = undefined
    }
    return { ok: true, saved: true, objectId }
  }
}

/** The address of the wallet that an import text makes. */
export const importedAddress = (pluginId: string, importText: string): string =>
  `imported${hash(pluginId, importText).slice(0, 20)}`

const codeOf = (pluginId: string): string => pluginId.toUpperCase()

/** Cosmos adds the payments that are broadcast and not saved. */
const signingNumber = (wallet: FakeWallet): bigint =>
  wallet.numberAtBroadcast == null
    ? wallet.number
    : wallet.numberAtBroadcast + BigInt(1)

/** The addresses of one wallet, the first one with no number. */
const nthAddress = (first: string, n: number): string =>
  n === 0 ? first : `${first}x${n}`

/** Whether an address is one of the wallet's whose first one is given. */
const isOf = (first: string, address: string): boolean =>
  address === first ||
  (address.startsWith(`${first}x`) &&
    /^\d+$/.test(address.slice(first.length + 1)))

function staged(handle: Handle): object {
  const { objectId, wallet, tx, signed, signedTx, sentTxid } = handle
  const { pluginId } = wallet
  const isToken = tx.tokenId != null
  const fee = tx.fee.toString()
  const txid = sentTxid ?? (signed && EARLY_TXID.has(pluginId) ? tx.txid : '')
  return {
    kind: 'transaction',
    objectId,
    createdAt: new Date(0).toISOString(),
    expiresAt: new Date(0).toISOString(),
    walletId: wallet.id,
    transaction: {
      txid,
      signedTx: wallet.garbled ? 'zz' : signedTx,
      tokenId: tx.tokenId,
      nativeAmount: `-${(isToken ? tx.amount : tx.amount + tx.fee).toString()}`,
      // The UTXO plugins fill in the list, and the others leave it empty:
      networkFees: COINS.has(pluginId)
        ? [{ tokenId: null, nativeAmount: fee }]
        : [],
      networkFee: isToken ? '0' : fee,
      parentNetworkFee: isToken ? fee : undefined,
      otherParams:
        pluginId === 'base' && !wallet.garbled
          ? { nonceUsed: String(tx.number) }
          : {}
    }
  }
}
