// What the routes take and answer, and the work of all but a lease's or a
// recovery's own.
// Amounts are native, in the smallest unit of their own currency, and every
// `feeNative` in that of the chain's fee coin. USD goes out as a number.

import { asOptional, asString, type Cleaner } from 'cleaners'

import { remember } from '../runner/redact'
import { type Budget, dayCap, type Total } from './budget'
import {
  asCount,
  asExact,
  asList,
  asPlain,
  type AssetConfig,
  type ChainConfig
} from './config'
import {
  asPrivateKeys,
  type Clock,
  type CurrencyWallets,
  type EngineClient,
  EngineUnavailable
} from './engineClient'
import { wordsOf } from './errors'
import type { Leases } from './leases'
import { dayOf, type Ledger, oneOf } from './ledger'
import {
  asNativeAmount,
  asPositiveAmount,
  feeMicros,
  type PricedAmount,
  spreadMicros,
  valueMicros
} from './money'
import { leastPaid } from './plugins'
import { multiplierOf, NoPrice, type Prices } from './prices'
import type { Recoveries } from './recover'
import { type Payment, RequestRefused } from './requests'
import { Refusal, route, type Routes } from './server'
import type { Spender } from './spend'
import type { Stopping } from './stopping'
import type { SessionKeeper } from './upkeep'

export interface PoolParts {
  chains: Map<string, ChainConfig>
  engine: EngineClient
  ledger: Ledger
  budget: Budget
  prices: Prices
  spender: Spender
  leases: Leases
  recoveries: Recoveries
  maxLeaseMinutes: number
  keeper: SessionKeeper
  clock: Clock
  stopping: Stopping
  log: (line: string) => void
}

/** One currency of the pool's, with its chain. */
interface PoolAsset {
  currency: string
  chainName: string
  chain: ChainConfig
  asset: AssetConfig
}

/** The caller's own names for things, which the ledger and the log keep. */
const asLabel: Cleaner<string> = raw => {
  const text = asString(raw)
  if (!/^\P{C}{1,200}$/u.test(text)) {
    throw new TypeError('Expected 1 to 200 characters')
  }
  return text
}

const asNoBody: Cleaner<undefined> = raw => {
  if (raw !== undefined) throw new TypeError('Expected no body')
  return undefined
}

/** The most keys of one recovery. */
export const MAX_KEYS = 50

const asKeyShape = asExact({
  /** The caller's own name for it. */
  name: asLabel,
  walletType: asLabel,
  /** A wallet's private keys, as its plugin keeps them. */
  privateKeys: asOptional(asPrivateKeys),
  /** One address's private key, of Bitcoin or a chain made from it. */
  wif: asOptional(asPlain)
})
type KeyShape = ReturnType<typeof asKeyShape>

/** One key, as the run that made it kept it. */
export type KeyFile = Pick<KeyShape, 'name' | 'walletType'> & Partial<KeyShape>

const asKeyFile: Cleaner<KeyFile> = raw => {
  const file = asKeyShape(raw)
  // Before anything else can meet them:
  remember([file.privateKeys, file.wif])
  if ((file.privateKeys == null) === (file.wif == null)) {
    throw new TypeError('Expected privateKeys or wif')
  }
  return file
}

const asKeyFiles: Cleaner<KeyFile[]> = raw => {
  const files = asList(asKeyFile)(raw)
  if (files.length < 1 || files.length > MAX_KEYS) {
    throw new TypeError(`Expected 1 to ${MAX_KEYS} keys`)
  }
  // The caller deletes a key by its name:
  if (new Set(files.map(({ name }) => name)).size !== files.length) {
    throw new TypeError('Expected a name of its own for each key')
  }
  return files
}

const runShape = {
  runId: asLabel,
  lane: asLabel,
  scenario: asLabel,
  surface: asLabel
}

type Run = { [K in keyof typeof runShape]: string }

const runOf = ({ runId, lane, scenario, surface }: Run): Run => ({
  runId,
  lane,
  scenario,
  surface
})

/** Micro-dollars as USD. */
const usd = (micros: number): number => micros / 1e6

const usdTotal = ({ spent, reserved, cap, remaining }: Total): Total => ({
  spent: usd(spent),
  reserved: usd(reserved),
  cap: usd(cap),
  remaining: usd(remaining)
})

/** A payment as its request is answered. */
const paidAnswer = ({ id, txid, feeNative, feeMicros }: Payment): object => ({
  id,
  txid,
  feeNative,
  feeUsd: usd(feeMicros)
})

const isSynced = (wallets: CurrencyWallets, walletId: string): boolean =>
  wallets.currencyWallets.some(
    wallet => wallet.walletId === walletId && wallet.syncStatus.totalRatio === 1
  )

export function poolRoutes(parts: PoolParts): Routes {
  const { chains, engine, ledger, prices, spender, clock, stopping } = parts
  const { leases, maxLeaseMinutes, log } = parts

  const assets = new Map<string, PoolAsset>()
  for (const [chainName, chain] of chains) {
    for (const [currency, asset] of chain.assets) {
      assets.set(currency, { currency, chainName, chain, asset })
    }
  }

  const asPoolAsset: Cleaner<PoolAsset> = raw => {
    const poolAsset = assets.get(asString(raw))
    if (poolAsset == null) {
      throw new TypeError("Expected a currency of the pool's")
    }
    return poolAsset
  }

  // -------------------------------------------------------------------------

  const asFundShape = asExact({
    requestId: asLabel,
    currency: asPoolAsset,
    address: asPlain,
    nativeAmount: asPositiveAmount,
    ...runShape
  })
  type FundBody = ReturnType<typeof asFundShape>

  const checkAmount = (
    { asset, chain }: PoolAsset,
    nativeAmount: string
  ): void => {
    if (BigInt(nativeAmount) > BigInt(asset.maxFund)) {
      throw new TypeError(`Expected ${asset.maxFund} at most at .nativeAmount`)
    }
    const least = leastPaid(chain.pluginId)
    if (asset.tokenId == null && BigInt(nativeAmount) < BigInt(least)) {
      throw new TypeError(`Expected ${least} at least at .nativeAmount`)
    }
  }

  const asFund: Cleaner<FundBody> = raw => {
    const body = asFundShape(raw)
    checkAmount(body.currency, body.nativeAmount)
    return body
  }

  const fund = async (body: FundBody): Promise<object> => {
    const { requestId, currency: poolAsset, address, nativeAmount } = body
    return paidAnswer(
      await spender.pay({
        purpose: 'fund',
        key: `fund:${requestId}`,
        leaseId: null,
        chain: poolAsset.chainName,
        currency: poolAsset.currency,
        address,
        nativeAmount,
        run: runOf(body)
      })
    )
  }

  // -------------------------------------------------------------------------

  const asTtl: Cleaner<number> = raw => {
    const minutes = asCount(raw)
    if (minutes > maxLeaseMinutes) {
      throw new TypeError(`Expected ${maxLeaseMinutes} at most`)
    }
    return minutes
  }

  const asChainName: Cleaner<string> = raw => {
    const name = asString(raw)
    if (!chains.has(name)) throw new TypeError("Expected a chain of the pool's")
    return name
  }

  const asLeaseShape = asExact({
    requestId: asLabel,
    chain: asChainName,
    ttlMinutes: asTtl,
    currency: asOptional(asPoolAsset),
    nativeAmount: asOptional(asPositiveAmount),
    ...runShape
  })
  type LeaseBody = ReturnType<typeof asLeaseShape>

  const asLease: Cleaner<LeaseBody> = raw => {
    const body = asLeaseShape(raw)
    const { chain, currency: poolAsset, nativeAmount } = body
    if (poolAsset == null && nativeAmount == null) return body
    if (nativeAmount == null) {
      throw new TypeError('Expected the amount of .currency at .nativeAmount')
    }
    if (poolAsset?.chainName !== chain) {
      throw new TypeError('Expected a currency of .chain at .currency')
    }
    checkAmount(poolAsset, nativeAmount)
    return body
  }

  const lease = async (body: LeaseBody): Promise<object> => {
    const { requestId, chain, ttlMinutes, currency, nativeAmount } = body
    const { topUp, ...lent } = await leases.lease({
      requestId,
      chain,
      ttlMinutes,
      currency: currency?.currency ?? null,
      nativeAmount: nativeAmount ?? null,
      ...runOf(body)
    })
    return { ...lent, topUp: topUp == null ? null : paidAnswer(topUp) }
  }

  const asRelease = asExact({ leaseId: asLabel })

  const release = async ({
    leaseId
  }: ReturnType<typeof asRelease>): Promise<object> => {
    const returned = await leases.release(leaseId)
    return {
      returned: returned.map(({ feeMicros, ...paid }) => ({
        ...paid,
        feeUsd: usd(feeMicros)
      }))
    }
  }

  // -------------------------------------------------------------------------

  const asRecover = asExact({ folder: asLabel, keys: asKeyFiles, ...runShape })

  /** Answers 200 also when a key failed, so that each one's end is told. */
  const recover = async (
    body: ReturnType<typeof asRecover>
  ): Promise<object> => {
    const results = await parts.recoveries.recover({
      folder: body.folder,
      keys: body.keys,
      run: runOf(body)
    })
    return {
      recovered: results.every(({ outcome }) => outcome !== 'failed'),
      results: results.map(({ sent, ...result }) => ({
        ...result,
        sent: sent.map(({ feeMicros, ...paid }) => ({
          ...paid,
          feeUsd: usd(feeMicros)
        }))
      }))
    }
  }

  // -------------------------------------------------------------------------

  /** The native units in one display unit of each of a chain's assets. */
  const multipliersOf = async (
    chain: ChainConfig,
    tokenIds: Array<string | null>
  ): Promise<Map<string | null, string | undefined>> => {
    const { fundingWalletId } = chain
    const [wallet, tokens] = await Promise.all([
      engine.wallet(fundingWalletId),
      tokenIds.some(tokenId => tokenId != null)
        ? engine.walletTokens(fundingWalletId)
        : undefined
    ])
    const allTokens = new Map(Object.entries(tokens?.allTokens ?? {}))
    return new Map(
      tokenIds.map(tokenId => [
        tokenId,
        multiplierOf(tokenId == null ? wallet : allTokens.get(tokenId))
      ])
    )
  }

  /** What a chain's funding wallet holds of each currency, by name. */
  const holdingsOf = async (
    chain: ChainConfig
  ): Promise<Map<string, { nativeAmount: string; multiplier?: string }>> => {
    const named = [...chain.assets]
    const [balances, multipliers] = await Promise.all([
      engine.balances(chain.fundingWalletId),
      multipliersOf(
        chain,
        named.map(([, { tokenId }]) => tokenId)
      )
    ])
    const holdings = new Map<
      string,
      { nativeAmount: string; multiplier?: string }
    >()
    for (const [currency, { tokenId }] of named) {
      // A token that is not enabled has no balance, which is not a zero one:
      const balance = balances.find(item => item.tokenId === tokenId)
      if (balance == null) continue
      const { nativeAmount } = balance
      const multiplier = multipliers.get(tokenId)
      holdings.set(currency, { nativeAmount, multiplier })
    }
    return holdings
  }

  const usdValue = (
    nativeAmount?: string,
    multiplier?: string,
    rate?: number
  ): number | null => {
    if (nativeAmount == null || multiplier == null || rate == null) return null
    try {
      return usd(valueMicros({ nativeAmount, multiplier, rate }))
    } catch {
      return null
    }
  }

  /** Never fails for the engine: what it cannot tell is null. */
  const budget = async (): Promise<object> => {
    let state: 'ready' | 'loading' | 'unavailable' = 'ready'
    const known: Awaited<ReturnType<typeof holdingsOf>> = new Map()
    let rates: Array<number | undefined> = []
    const listed = [...assets.values()]

    const wallets = await engine.currencyWallets().catch((error: unknown) => {
      log(`The budget has no wallets: ${wordsOf(error)}`)
      return undefined
    })
    if (wallets == null) {
      state = 'unavailable'
    } else {
      const readChain = async (chain: ChainConfig): Promise<void> => {
        if (!isSynced(wallets, chain.fundingWalletId)) {
          if (state === 'ready') state = 'loading'
          return
        }
        try {
          const holdings = await holdingsOf(chain)
          // One that began to read again meanwhile shows too little:
          const wallet = await engine.wallet(chain.fundingWalletId)
          if (wallet.syncStatus.totalRatio !== 1) {
            if (state === 'ready') state = 'loading'
            return
          }
          for (const [currency, holding] of holdings) {
            known.set(currency, holding)
          }
        } catch (error) {
          if (error instanceof EngineUnavailable) state = 'unavailable'
          log(`The budget has no ${chain.pluginId}: ${wordsOf(error)}`)
        }
      }
      ;[rates] = await Promise.all([
        prices
          .rates(
            listed.map(({ chain, asset }) => ({
              pluginId: chain.pluginId,
              tokenId: asset.tokenId
            }))
          )
          .catch((error: unknown) => {
            log(`The budget has no prices: ${wordsOf(error)}`)
            return []
          }),
        ...[...chains.values()].map(readChain)
      ])
    }

    const spendWallets = await leases.report(wallets)
    const today = dayOf(clock.now())
    const { day, month } = parts.budget.totals(today)
    return {
      day: usdTotal(day),
      month: usdTotal(month),
      balances: listed.map(({ currency, asset: { floor } }, i) => {
        const { nativeAmount, multiplier } = known.get(currency) ?? {}
        return {
          currency,
          nativeAmount: nativeAmount ?? null,
          usd: usdValue(nativeAmount, multiplier, rates[i]),
          floor,
          belowFloor:
            nativeAmount == null ? null : BigInt(nativeAmount) < BigInt(floor)
        }
      }),
      spendWallets,
      ranToday: ledger.state.ranOn(today),
      unresolved: [...ledger.state.open.values()].map(({ line, sentTxid }) => ({
        id: line.id,
        purpose: line.purpose,
        currency: line.currency,
        nativeAmount: line.nativeAmount,
        day: line.day,
        txid: sentTxid ?? line.txid
      })),
      engine: { state, lastTouch: parts.keeper.lastTouch ?? null }
    }
  }

  /** The funding wallets. One that is not loaded yet has nothing but nulls. */
  const wallets = async (): Promise<object> => {
    const all = await engine.currencyWallets()
    const lists = await Promise.all(
      [...chains.values()].map(async ({ fundingWalletId, assets }) => {
        const isLoaded = all.currencyWallets.some(
          ({ walletId }) => walletId === fundingWalletId
        )
        const wasSynced = isSynced(all, fundingWalletId)
        const [addresses, read] = await Promise.all([
          isLoaded ? engine.addresses(fundingWalletId) : [],
          wasSynced ? engine.balances(fundingWalletId) : []
        ])
        // One that began to read again meanwhile shows too little:
        const synced =
          wasSynced &&
          (await engine.wallet(fundingWalletId)).syncStatus.totalRatio === 1
        const balances = synced ? read : []
        return [...assets].map(([currency, { tokenId }]) => {
          const balance = balances.find(item => item.tokenId === tokenId)
          return {
            currency,
            address: addresses[0] ?? null,
            nativeAmount: balance?.nativeAmount ?? null,
            displayAmount: balance?.displayAmount ?? null,
            synced
          }
        })
      })
    )
    return lists.flat()
  }

  // -------------------------------------------------------------------------

  const asAmount = asExact({
    currency: asPoolAsset,
    nativeAmount: asNativeAmount
  })
  const asRecordShape = asExact({
    kind: oneOf('send', 'return', 'swap', 'topUp'),
    currency: asPoolAsset,
    txid: asPlain,
    nativeAmount: asNativeAmount,
    feeNative: asNativeAmount,
    ...runShape,
    received: asOptional(asAmount)
  })
  type RecordBody = ReturnType<typeof asRecordShape>

  const asRecord: Cleaner<RecordBody> = raw => {
    const body = asRecordShape(raw)
    if ((body.kind === 'swap') !== (body.received != null)) {
      throw new TypeError(
        `Expected ${
          body.kind === 'swap' ? 'what the swap gave' : 'nothing'
        } at .received`
      )
    }
    return body
  }

  /** Prices amounts with one call for all their rates. */
  const price = async (
    amounts: Array<{ poolAsset: PoolAsset; coin?: true; nativeAmount: string }>
  ): Promise<PricedAmount[]> => {
    const items = amounts.map(({ poolAsset, coin, nativeAmount }) => ({
      chain: poolAsset.chain,
      tokenId: coin === true ? null : poolAsset.asset.tokenId,
      nativeAmount
    }))
    const used = [...new Set(items.map(({ chain }) => chain))]
    const [rates, ...multipliers] = await Promise.all([
      prices.rates(
        items.map(({ chain: { pluginId }, tokenId }) => ({ pluginId, tokenId }))
      ),
      ...used.map(
        async chain =>
          await multipliersOf(
            chain,
            items.filter(item => item.chain === chain).map(item => item.tokenId)
          )
      )
    ])
    return items.map(({ chain, tokenId, nativeAmount }, i) => {
      const multiplier = multipliers[used.indexOf(chain)].get(tokenId)
      const rate = rates[i]
      if (multiplier == null || rate == null) {
        throw new NoPrice(`The engine has no price on ${chain.pluginId}`)
      }
      return { nativeAmount, multiplier, rate }
    })
  }

  /**
   * Refuses a cost that no payment has. Once entered, it would count against
   * the caps until the month is over, and nothing can take it back.
   */
  const costOf = (field: string, count: () => number): number => {
    const most = dayCap(dayOf(clock.now()))
    let micros = Infinity
    try {
      micros = count()
    } catch (error) {
      if (!(error instanceof RangeError)) {
        throw new NoPrice('The amounts cannot be priced')
      }
    }
    if (micros <= most) return micros
    throw new Refusal(
      'bad request',
      `Expected a cost of USD ${usd(most)} at most at ${field}`
    )
  }

  const record = async (body: RecordBody): Promise<object> => {
    const { kind, currency: poolAsset, received, txid } = body
    const { nativeAmount, feeNative } = body
    const { pluginId } = poolAsset.chain
    const refuseKnown = (): void => {
      if (ledger.state.ownerOfTxid(pluginId, txid) != null) {
        throw new Refusal(
          'already recorded',
          'The ledger has this transaction already'
        )
      }
      // The pool's own payment may be entered here in place of `settle`, which
      // could then never have its txid. A wallet shows the fee with the amount:
      const own = [...ledger.state.open.values()].filter(
        ({ line, sentTxid }) =>
          line.pluginId === pluginId &&
          (sentTxid ?? line.txid) == null &&
          line.currency === poolAsset.currency &&
          [
            BigInt(line.nativeAmount),
            BigInt(line.nativeAmount) + BigInt(line.feeNative)
          ].includes(BigInt(nativeAmount))
      )
      const left = own.find(({ line }) => !spender.isSending(line.id))
      if (left != null) {
        throw new RequestRefused(
          'unresolved',
          'This may be a payment of the pool that is open. A person closes that one with `pool settle`, and not with `record`',
          left.line.id
        )
      }
      if (own.length > 0) {
        throw new Refusal(
          'busy',
          'This may be a payment of the pool that is on its way'
        )
      }
    }
    refuseKnown()
    const [fee, sent, got] = await price([
      { poolAsset, coin: true, nativeAmount: feeNative },
      ...(received == null
        ? []
        : [
            { poolAsset, nativeAmount },
            {
              poolAsset: received.currency,
              nativeAmount: received.nativeAmount
            }
          ])
    ])
    const costs = {
      feeMicros: costOf('.feeNative', () => feeMicros(fee)),
      spreadMicros:
        received == null
          ? 0
          : costOf('.nativeAmount or .received', () => spreadMicros(sent, got))
    }

    // From here on nothing else can run, so a txid is never entered twice:
    refuseKnown()
    stopping.check()
    const { id } = ledger.append({
      kind: 'record',
      what: kind,
      chain: poolAsset.chainName,
      pluginId,
      currency: poolAsset.currency,
      tokenId: poolAsset.asset.tokenId,
      nativeAmount,
      feeNative,
      ...costs,
      received:
        received == null
          ? null
          : {
              currency: received.currency.currency,
              nativeAmount: received.nativeAmount
            },
      run: runOf(body),
      txid
    })
    return {
      id,
      feeUsd: usd(costs.feeMicros),
      spreadUsd: usd(costs.spreadMicros)
    }
  }

  // -------------------------------------------------------------------------

  return new Map([
    ['POST /fund', route(asFund, fund)],
    ['POST /lease', route(asLease, lease)],
    ['POST /release', route(asRelease, release)],
    ['POST /recover', route(asRecover, recover)],
    [
      'GET /budget',
      route(asNoBody, async () => await stopping.whileRunning(budget))
    ],
    [
      'GET /wallets',
      route(asNoBody, async () => await stopping.whileRunning(wallets))
    ],
    [
      'POST /record',
      route(
        asRecord,
        async body =>
          await stopping.whileRunning(async () => await record(body))
      )
    ]
  ])
}
