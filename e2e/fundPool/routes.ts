// What the routes `fund`, `budget`, `wallets` and `record` take and answer.
// Amounts are native, in the smallest unit of their own currency, and every
// `feeNative` in that of the chain's fee coin. USD goes out as a number.

import { asOptional, asString, type Cleaner } from 'cleaners'

import type { Budget, Total } from './budget'
import { asExact, type AssetConfig, type ChainConfig } from './config'
import {
  type Clock,
  type CurrencyWallets,
  type EngineClient,
  EngineUnavailable
} from './engineClient'
import { dayOf, type Ledger, oneOf } from './ledger'
import {
  asNativeAmount,
  asPositiveAmount,
  feeMicros,
  type PricedAmount,
  spreadMicros,
  valueMicros
} from './money'
import { multiplierOf, NoPrice, type Prices } from './prices'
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
  keeper: SessionKeeper
  clock: Clock
  stopping: Stopping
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

/** No `?` or `:`, so that a payment URI's own amount is never read. */
const asPlain: Cleaner<string> = raw => {
  const text = asString(raw)
  if (!/^[a-z0-9]{1,200}$/i.test(text)) {
    throw new TypeError('Expected letters and digits only')
  }
  return text
}

const asNoBody: Cleaner<undefined> = raw => {
  if (raw !== undefined) throw new TypeError('Expected no body')
  return undefined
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

const isSynced = (wallets: CurrencyWallets, walletId: string): boolean =>
  wallets.currencyWallets.some(
    wallet => wallet.walletId === walletId && wallet.syncStatus.totalRatio === 1
  )

export function poolRoutes(parts: PoolParts): Routes {
  const { chains, engine, ledger, prices, spender, clock, stopping } = parts

  const assets = new Map<string, PoolAsset>()
  for (const [chainName, chain] of chains) {
    for (const [currency, asset] of chain.assets) {
      assets.set(currency, { currency, chainName, chain, asset })
    }
  }

  const asPoolAsset: Cleaner<PoolAsset> = raw => {
    const found = assets.get(asString(raw))
    if (found == null) throw new TypeError("Expected a currency of the pool's")
    return found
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

  const asFund: Cleaner<FundBody> = raw => {
    const body = asFundShape(raw)
    const { maxFund } = body.currency.asset
    if (BigInt(body.nativeAmount) > BigInt(maxFund)) {
      throw new TypeError(`Expected ${maxFund} at most at .nativeAmount`)
    }
    return body
  }

  const fund = async (body: FundBody): Promise<object> => {
    const { requestId, currency: found, address, nativeAmount } = body
    const paid = await spender.pay({
      purpose: 'fund',
      key: `fund:${requestId}`,
      leaseId: null,
      chain: found.chainName,
      currency: found.currency,
      address,
      nativeAmount,
      run: runOf(body)
    })
    return {
      id: paid.id,
      txid: paid.txid,
      feeNative: paid.feeNative,
      feeUsd: usd(paid.feeMicros)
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

    const wallets = await engine.currencyWallets().catch(() => undefined)
    if (wallets == null) {
      state = 'unavailable'
    } else {
      const readChain = async (chain: ChainConfig): Promise<void> => {
        if (!isSynced(wallets, chain.fundingWalletId)) {
          if (state === 'ready') state = 'loading'
          return
        }
        try {
          for (const [currency, holding] of await holdingsOf(chain)) {
            known.set(currency, holding)
          }
        } catch (error) {
          if (error instanceof EngineUnavailable) state = 'unavailable'
        }
      }
      ;[rates] = await Promise.all([
        prices.rates(
          listed.map(({ chain, asset }) => ({
            pluginId: chain.pluginId,
            tokenId: asset.tokenId
          }))
        ),
        ...[...chains.values()].map(readChain)
      ])
    }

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
      spendWallets: [],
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
        const synced = isSynced(all, fundingWalletId)
        const [addresses, balances] = await Promise.all([
          isLoaded ? engine.addresses(fundingWalletId) : [],
          synced ? engine.balances(fundingWalletId) : []
        ])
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
    amounts: Array<{ found: PoolAsset; coin?: true; nativeAmount: string }>
  ): Promise<PricedAmount[]> => {
    const items = amounts.map(({ found, coin, nativeAmount }) => ({
      chain: found.chain,
      tokenId: coin === true ? null : found.asset.tokenId,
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

  const record = async (body: RecordBody): Promise<object> => {
    const { kind, currency: found, received, txid } = body
    const { nativeAmount, feeNative } = body
    const { pluginId } = found.chain
    const refuseKnown = (): void => {
      if (ledger.state.ownerOfTxid(pluginId, txid) != null) {
        throw new Refusal(
          'already recorded',
          'The ledger has this transaction already'
        )
      }
    }
    refuseKnown()
    const [fee, sent, got] = await price([
      { found, coin: true, nativeAmount: feeNative },
      ...(received == null
        ? []
        : [
            { found, nativeAmount },
            { found: received.currency, nativeAmount: received.nativeAmount }
          ])
    ])
    let costs: { feeMicros: number; spreadMicros: number }
    try {
      costs = {
        feeMicros: feeMicros(fee),
        spreadMicros: received == null ? 0 : spreadMicros(sent, got)
      }
    } catch {
      throw new NoPrice('The amounts cannot be priced')
    }

    // From here on nothing else can run, so a txid is never entered twice:
    refuseKnown()
    stopping.check()
    const { id } = ledger.append({
      kind: 'record',
      what: kind,
      chain: found.chainName,
      pluginId,
      currency: found.currency,
      tokenId: found.asset.tokenId,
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
