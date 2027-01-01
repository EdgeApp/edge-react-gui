// The only code that calls the engine. It speaks to the loopback port in the
// engine's run file, with the token and the session read afresh from the
// owner's private files before every call, since a restart changes both. Each
// route it may use is one entry of `ENGINE_ROUTES` with one typed function:
// nothing takes a free path. The session id is part of the engine's paths, so
// an error names the route's template and never the path.

import { request as httpRequest } from 'node:http'
import { join } from 'node:path'

import {
  asArray,
  asBoolean,
  asEither,
  asJSON,
  asMaybe,
  asNull,
  asNumber,
  asObject,
  asOptional,
  asString,
  asUnknown,
  type Cleaner
} from 'cleaners'

import {
  REQUEST_BUDGET_HEADER,
  requestBudgetFor
} from '../../src/cli/requestBudget'
import { hide, remember } from '../runner/redact'
import {
  asPlainObject,
  asText,
  inField,
  PrivateFileError,
  readPrivateFile
} from './config'
import { OwnError } from './errors'
import { asNativeAmount } from './money'

/** The time and its timers, so that no test waits for a real one. */
export interface Clock {
  now: () => Date
  /** Runs something later. Answers how to cancel it. */
  after: (ms: number, run: () => void) => () => void
}

export const realClock: Clock = {
  now: () => new Date(),
  after(ms, run) {
    const timer = setTimeout(run, ms)
    return () => {
      clearTimeout(timer)
    }
  }
}

export const sleep = async (clock: Clock, ms: number): Promise<void> => {
  await new Promise<void>(resolve => {
    clock.after(ms, resolve)
  })
}

const SECONDS = 1000
const MINUTES = 60 * SECONDS

interface Route {
  method: 'GET' | 'POST'
  path: string
  /** The most one call takes. The engine itself has no limit. */
  limitMs: number
}

const account = (
  method: Route['method'],
  path: string,
  limitMs = 30 * SECONDS
): Route => ({ method, path: `/account/{sessionId}/${path}`, limitMs })

/** Every engine route the service may call. */
export const ENGINE_ROUTES = {
  touch: account('POST', 'touch'),
  resync: account('POST', 'wallet/resync-blockchain', 60 * SECONDS),

  currencyWallets: account('GET', 'currency-wallets'),
  wallet: account('GET', 'wallet'),
  walletTokens: account('GET', 'wallet/tokens'),
  balanceMap: account('GET', 'wallet/balance-map'),
  getAddresses: account('GET', 'wallet/get-addresses'),
  getNumTransactions: account('GET', 'wallet/get-num-transactions'),
  /** The limit is for all the pages of one read together. */
  getTransactions: account('GET', 'wallet/get-transactions', 60 * SECONDS),

  ratesQuery: {
    method: 'POST',
    path: '/rates/query',
    limitMs: 30 * SECONDS
  } as const,

  getMaxSpendable: account('POST', 'wallet/get-max-spendable', 60 * SECONDS),
  makeSpend: account('POST', 'wallet/make-spend', 60 * SECONDS),
  sweepPrivateKeys: account('POST', 'wallet/sweep-private-keys', 3 * MINUTES),
  signTx: account('POST', 'sign-tx/{objectId}'),
  broadcastTx: account('POST', 'broadcast-tx/{objectId}', 60 * SECONDS),
  saveTx: account('POST', 'save-tx/{objectId}'),

  createCurrencyWallet: account('POST', 'create-currency-wallet', 2 * MINUTES),
  renameWallet: account('POST', 'wallet/rename-wallet'),
  changeWalletStates: account('POST', 'change-wallet-states'),
  changeEnabledTokenIds: account('POST', 'wallet/change-enabled-token-ids'),
  getRawPrivateKey: account('GET', 'get-raw-private-key')
} satisfies Record<string, Route>

export type RouteName = keyof typeof ENGINE_ROUTES

/** No usable answer came from the engine. */
export class EngineUnavailable extends OwnError {
  readonly code = 'engine unavailable'

  /** `sessionGone` when the engine answered that it has no such session. */
  constructor(message: string, readonly sessionGone = false) {
    super(message)
  }
}

/** It was asked, and did not answer in time. It may do the work all the same. */
export class EngineLate extends EngineUnavailable {}

/** The engine answered with an error of its own. */
export class EngineRefused extends OwnError {
  readonly code = 'refused by the engine'

  constructor(
    readonly route: RouteName,
    readonly engineCode: string,
    /** The engine's words, for telling its errors apart and not for a log. */
    readonly engineMessage: string
  ) {
    super(`${ENGINE_ROUTES[route].path} answered ${engineCode}`)
  }
}

/** The answers that say the engine is not ready for any call. */
const UNREADY_CODES = new Set([
  'ENGINE_SHUTTING_DOWN',
  'FORBIDDEN',
  'INVALID_SESSION',
  'SESSION_EXPIRED',
  'UNAUTHORIZED'
])
const SESSION_GONE_CODES = new Set(['INVALID_SESSION', 'SESSION_EXPIRED'])

// ---------------------------------------------------------------------------
// The transport

export interface EngineRequest {
  port: number
  method: string
  path: string
  headers: Record<string, string>
  body?: string
}

export type Transport = (
  request: EngineRequest,
  signal: AbortSignal
) => Promise<{ status: number; text: string }>

/** One request on a connection of its own, always to this computer. */
export const loopback: Transport = async (request, signal) =>
  await new Promise((resolve, reject) => {
    const { port, method, path, headers, body } = request
    const sending = httpRequest(
      { host: '127.0.0.1', port, method, path, headers, signal, agent: false },
      answer => {
        const parts: Buffer[] = []
        answer.on('data', (part: Buffer) => parts.push(part))
        answer.on('error', reject)
        answer.on('end', () => {
          resolve({
            status: answer.statusCode ?? 0,
            text: Buffer.concat(parts).toString('utf8')
          })
        })
      }
    )
    sending.on('error', reject)
    sending.end(body)
  })

// ---------------------------------------------------------------------------
// The shapes

const asRunFile = asJSON(asObject({ tcpPort: asNumber, tcpToken: asText }))
const asSessionFile = asJSON(asObject({ sessionId: asText }))

const asErrorBody = asJSON(
  asObject({ error: asObject({ code: asText, message: asString }) })
)

const asTokenId = asEither(asString, asNull)

const walletShape = {
  walletId: asText,
  type: asString,
  name: asEither(asString, asNull),
  pluginId: asString,
  currencyCode: asString,
  blockHeight: asNumber,
  syncStatus: asObject({ totalRatio: asNumber }),
  enabledTokenIds: asArray(asString),
  detectedTokenIds: asArray(asString),
  /** Enabled, and not accepted on the chain, as with an XRP trust line. */
  unactivatedTokenIds: asArray(asString)
}
const asWalletSummary = asObject(walletShape)

const asDenominations = asArray(
  asObject({ name: asString, multiplier: asString })
)
const asWallet = asObject({ ...walletShape, denominations: asDenominations })

const asCurrencyWallets = asObject({
  currencyWallets: asArray(asWalletSummary),
  unloadedWallets: asArray(
    asObject({ walletId: asString, walletType: asString })
  )
})

const asWalletTokens = asObject({
  allTokens: asObject(
    asObject({ currencyCode: asString, denominations: asDenominations })
  )
})

const asBalances = asObject({
  balances: asArray(
    asObject({
      tokenId: asTokenId,
      nativeAmount: asNativeAmount,
      displayAmount: asEither(asString, asNull)
    })
  )
})

const asAddresses = asObject({
  addresses: asArray(asObject({ publicAddress: asText }))
})

const asTransactions = asObject({
  transactions: asArray(
    asObject({
      txid: asString,
      blockHeight: asNumber,
      isSend: asBoolean,
      ourReceiveAddresses: asOptional(asArray(asString), () => [])
    })
  ),
  total: asNumber
})

const asRates = asObject({
  crypto: asArray(
    asObject({
      pluginId: asString,
      tokenId: asTokenId,
      // One that is no number loses only itself:
      rate: asMaybe(asNumber),
      unavailable: asMaybe(asBoolean, true)
    })
  )
})

const asStagedTx = asObject({
  objectId: asText,
  transaction: asObject({
    txid: asString,
    signedTx: asString,
    nativeAmount: asString,
    networkFee: asOptional(asString),
    parentNetworkFee: asOptional(asString),
    networkFees: asOptional(
      asArray(asObject({ tokenId: asTokenId, nativeAmount: asString })),
      () => []
    ),
    otherParams: asOptional(asUnknown)
  })
})

const asSaved = asObject({ saved: asBoolean })

/**
 * A wallet's private keys, as its plugin keeps them. The two that decide a
 * UTXO wallet's addresses beside its seed have a type.
 */
export type PrivateKeys = Partial<ReturnType<typeof asFormat>> &
  Record<string, unknown>
const asFormat = asObject({
  format: asOptional(asString),
  coinType: asOptional(asNumber)
})
export const asPrivateKeys: Cleaner<PrivateKeys> = raw => {
  const keys = asPlainObject(raw)
  for (const name of ['format', 'coinType'] as const) {
    // One at a time, so that an error names it:
    inField(`.${name}`, () => asFormat.shape[name](keys[name]))
  }
  return asFormat.withRest(keys)
}

export type WalletSummary = ReturnType<typeof asWalletSummary>
export type EngineWallet = ReturnType<typeof asWallet>
export type CurrencyWallets = ReturnType<typeof asCurrencyWallets>
export type WalletTokens = ReturnType<typeof asWalletTokens>
export type Balance = ReturnType<typeof asBalances>['balances'][number]
export type EngineTx = ReturnType<typeof asTransactions>['transactions'][number]
export type Rate = ReturnType<typeof asRates>['crypto'][number]
export type StagedTx = ReturnType<typeof asStagedTx>

export interface Asset {
  pluginId: string
  tokenId: string | null
}

export interface SpendInfo {
  tokenId: string | null
  spendTargets: Array<{ publicAddress: string; nativeAmount?: string }>
  memos?: Array<{ type: 'text'; value: string }>
  /** Left out for the plugin's own fee. */
  networkFeeOption?: 'custom'
  /** For a plugin of Bitcoin's kind. */
  customNetworkFee?: { satPerByte: string }
}

/**
 * Whether the account has archived a wallet. The list holds every wallet that
 * is not, once the account is the pool's, as its funding wallet tells.
 */
export const isArchivedIn = (
  { currencyWallets, unloadedWallets }: CurrencyWallets,
  walletId: string,
  fundingWalletId: string
): boolean => {
  const loaded = currencyWallets.map(wallet => wallet.walletId)
  return (
    loaded.includes(fundingWalletId) &&
    !loaded.includes(walletId) &&
    unloadedWallets.every(wallet => wallet.walletId !== walletId)
  )
}

const PAGE = 99

interface CallOptions<T> {
  objectId?: string
  query?: Record<string, string | undefined>
  body?: object
  answer: Cleaner<T>
  /** Less than the route's own limit. */
  limitMs?: number
}

const asNothing: Cleaner<undefined> = () => undefined

// ---------------------------------------------------------------------------

export class EngineClient {
  /**
   * How often the engine's credentials were seen to change. Another count
   * means another engine, with none of the state the last one had.
   */
  restarts = 0
  private lastCredentials: string | undefined
  /** The end of the last change of a wallet's state. They run one at a time. */
  private lastChange: Promise<unknown> = Promise.resolve()

  constructor(
    private readonly opts: {
      engineRunDir: string
      fundingWalletIds: Iterable<string>
      clock: Clock
      transport?: Transport
    }
  ) {}

  /** Keeps the session from idling out. */
  async touch(): Promise<void> {
    await this.call('touch', { answer: asNothing })
  }

  /** Has a wallet read the chain again: its sync ratio starts from zero. */
  async resync(walletId: string): Promise<void> {
    await this.call('resync', { body: { walletId }, answer: asNothing })
  }

  async currencyWallets(): Promise<CurrencyWallets> {
    return await this.call('currencyWallets', { answer: asCurrencyWallets })
  }

  async wallet(walletId: string): Promise<EngineWallet> {
    return await this.call('wallet', { query: { walletId }, answer: asWallet })
  }

  async walletTokens(walletId: string): Promise<WalletTokens> {
    return await this.call('walletTokens', {
      query: { walletId },
      answer: asWalletTokens
    })
  }

  async balances(walletId: string): Promise<Balance[]> {
    const { balances } = await this.call('balanceMap', {
      query: { walletId },
      answer: asBalances
    })
    return balances
  }

  async addresses(walletId: string): Promise<string[]> {
    const { addresses } = await this.call('getAddresses', {
      query: { walletId },
      answer: asAddresses
    })
    return addresses.map(address => address.publicAddress)
  }

  async countTransactions(
    walletId: string,
    tokenId: string | null
  ): Promise<number> {
    const { numTransactions } = await this.call('getNumTransactions', {
      query: { walletId, tokenId: tokenId ?? undefined },
      answer: asObject({ numTransactions: asNumber })
    })
    return numTransactions
  }

  /**
   * Reads a wallet's transactions of one asset, newest first, page by page
   * until `enough` says so or there are no more.
   */
  async transactions(opts: {
    walletId: string
    tokenId: string | null
    since?: Date
    enough?: (read: readonly EngineTx[]) => boolean
  }): Promise<EngineTx[]> {
    const { walletId, tokenId, since, enough = () => false } = opts
    const until =
      this.opts.clock.now().getTime() + ENGINE_ROUTES.getTransactions.limitMs
    const read: EngineTx[] = []
    for (;;) {
      const page = await this.call('getTransactions', {
        query: {
          walletId,
          tokenId: tokenId ?? undefined,
          spamThreshold: '0',
          startDate: since?.toISOString(),
          limit: String(PAGE),
          offset: String(read.length)
        },
        answer: asTransactions,
        limitMs: until - this.opts.clock.now().getTime()
      })
      read.push(...page.transactions)
      if (
        page.transactions.length === 0 ||
        read.length >= page.total ||
        enough(read)
      ) {
        return read
      }
    }
  }

  /** The engine's own answers in USD. `prices.ts` decides which are prices. */
  async rates(assets: Asset[]): Promise<Rate[]> {
    const { crypto } = await this.call('ratesQuery', {
      body: {
        crypto: assets.map(({ pluginId, tokenId }) => ({
          pluginId,
          tokenId,
          targetFiat: 'iso:USD'
        }))
      },
      answer: asRates
    })
    return crypto
  }

  async maxSpendable(walletId: string, spendInfo: SpendInfo): Promise<string> {
    const { nativeAmount } = await this.call('getMaxSpendable', {
      body: { walletId, spendInfo },
      answer: asObject({ nativeAmount: asNativeAmount })
    })
    return nativeAmount
  }

  /** Builds a spend. Nothing is signed and nothing moves. */
  async makeSpend(walletId: string, spendInfo: SpendInfo): Promise<StagedTx> {
    return await this.call('makeSpend', {
      body: { walletId, spendInfo },
      answer: asStagedTx
    })
  }

  /** Builds a spend of all that a key holds, into a wallet. */
  async sweep(walletId: string, privateKeys: string[]): Promise<StagedTx> {
    return await this.call('sweepPrivateKeys', {
      body: { walletId, spendInfo: { privateKeys } },
      answer: asStagedTx
    })
  }

  async sign(objectId: string): Promise<StagedTx> {
    return await this.call('signTx', { objectId, answer: asStagedTx })
  }

  /** Moves the money. Repeated on one handle, it sends the same bytes. */
  async broadcast(objectId: string, limitMs: number): Promise<StagedTx> {
    return await this.call('broadcastTx', {
      objectId,
      answer: asStagedTx,
      limitMs
    })
  }

  /** Has the wallet record the transaction. Throws when it did not. */
  async save(objectId: string): Promise<void> {
    const { saved } = await this.call('saveTx', { objectId, answer: asSaved })
    if (!saved) {
      throw new OwnError(
        "the engine answered a saveError, which the engine's own log shows"
      )
    }
  }

  async createWallet(opts: {
    walletType: string
    name: string
    importText?: string
  }): Promise<WalletSummary> {
    return await this.call('createCurrencyWallet', {
      body: opts,
      answer: asWalletSummary
    })
  }

  async rename(walletId: string, name: string): Promise<void> {
    await this.call('renameWallet', {
      body: { walletId, name },
      answer: asNothing
    })
  }

  /**
   * Archives a wallet, or takes it back. Core puts back the states of all
   * wallets with each change, as they were when it began, so of two changes at
   * once one is lost. So each waits for its turn, but for those that a person
   * makes with the CLI. `onTurn` has the last word right before the call: false
   * leaves the wallet as it is. Answers whether the call was made.
   */
  async setArchived(
    walletId: string,
    archived: boolean,
    onTurn: () => boolean = () => true
  ): Promise<boolean> {
    const turn = this.lastChange.then(async () => {
      if (!onTurn()) return false
      await this.call('changeWalletStates', {
        body: { walletStates: { [walletId]: { archived } } },
        answer: asNothing
      })
      return true
    })
    // One that fails holds up no other. The route's limit ends only the wait
    // for one: core goes on with it, and can still undo the next one:
    this.lastChange = turn.catch(() => {})
    return await turn
  }

  async enableTokens(walletId: string, tokenIds: string[]): Promise<void> {
    await this.call('changeEnabledTokenIds', {
      body: { walletId, tokenIds },
      answer: asNothing
    })
  }

  /** A spend or recovery wallet's keys; never a funding wallet's. */
  async rawPrivateKey(walletId: string): Promise<PrivateKeys> {
    // The engine takes any unique beginning of an id for the whole one:
    for (const fundingWalletId of this.opts.fundingWalletIds) {
      if (fundingWalletId.startsWith(walletId)) {
        throw new Error("A funding wallet's private key is never read")
      }
    }
    return await this.call('getRawPrivateKey', {
      query: { walletId },
      answer: asPrivateKeys
    })
  }

  private async call<T>(name: RouteName, opts: CallOptions<T>): Promise<T> {
    const route: Route = ENGINE_ROUTES[name]
    const { query = {}, body, answer, limitMs = route.limitMs } = opts
    const { port, token, sessionId } = this.readCredentials()

    const search = new URLSearchParams()
    for (const [field, value] of Object.entries(query)) {
      if (value != null) search.set(field, value)
    }
    const path = route.path
      .replace('{sessionId}', encodeURIComponent(sessionId))
      .replace('{objectId}', encodeURIComponent(opts.objectId ?? ''))

    const limit = new AbortController()
    const cancel = this.opts.clock.after(Math.max(0, limitMs), () => {
      limit.abort()
    })
    let status: number
    let text: string
    try {
      const send = this.opts.transport ?? loopback
      ;({ status, text } = await send(
        {
          port,
          method: route.method,
          path: search.size > 0 ? `${path}?${search.toString()}` : path,
          headers: {
            'x-edge-token': token,
            // `get-transactions` gives up on its rates at this, so that its
            // answer still comes in time:
            [REQUEST_BUDGET_HEADER]: String(requestBudgetFor(limitMs)),
            ...(body == null ? {} : { 'content-type': 'application/json' })
          },
          body: body == null ? undefined : JSON.stringify(body)
        },
        limit.signal
      ))
    } catch {
      if (limit.signal.aborted) {
        throw new EngineLate(`${route.path} passed its limit`)
      }
      throw new EngineUnavailable(`${route.path} could not be reached`)
    } finally {
      cancel()
    }

    if (status < 200 || status > 299) {
      let error: { code: string; message: string }
      try {
        error = asErrorBody(text).error
      } catch {
        throw new EngineUnavailable(`${route.path} answered ${status}`)
      }
      if (UNREADY_CODES.has(error.code)) {
        throw new EngineUnavailable(
          `${route.path} answered ${error.code}`,
          SESSION_GONE_CODES.has(error.code)
        )
      }
      throw new EngineRefused(name, error.code, hide(error.message))
    }
    try {
      return text === '' ? answer(undefined) : asJSON(answer)(text)
    } catch {
      // Not the cleaner's message, which quotes the answer:
      throw new EngineUnavailable(
        `${route.path} answered in a form this service does not know`
      )
    }
  }

  private readCredentials(): {
    port: number
    token: string
    sessionId: string
  } {
    const read = <T>(name: string, clean: Cleaner<T>): T => {
      try {
        return clean(readPrivateFile(join(this.opts.engineRunDir, name)))
      } catch (error) {
        const reason =
          error instanceof PrivateFileError ? error.reason : 'is malformed'
        throw new EngineUnavailable(`The engine's ${name} ${reason}`)
      }
    }
    const { tcpPort, tcpToken } = read('engine.json', asRunFile)
    const { sessionId } = read('session.json', asSessionFile)
    const credentials = JSON.stringify([tcpPort, tcpToken, sessionId])
    if (credentials !== this.lastCredentials) {
      if (this.lastCredentials != null) this.restarts += 1
      this.lastCredentials = credentials
      // So that no log can show them:
      remember([tcpToken, sessionId])
    }
    return { port: tcpPort, token: tcpToken, sessionId }
  }
}
