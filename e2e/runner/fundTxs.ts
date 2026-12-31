// What the transactions of a funded scenario's wallets mean: what goes into the
// fund pool's ledger, which swap was paid out, which one-run key the phone
// swept, and what nothing explains. It reads nothing and decides on no key:
// funds.ts hands it what the peer showed, and settle.ts keeps the keys by what
// it says here.
//
//   - Every outgoing transaction is entered once, by its txid.
//   - What the phone saved of one (`savedAction`, `spendTargets`) can come late
//     or never. A transaction that nothing explains is a send that holds the
//     keys, since it may be a swap whose payout is on its way.
//   - An incoming one that nothing names by its txid is a payout or a sweep
//     only when it can be nothing else, so never while a wallet is unread.
//   - One of a leased wallet that may be another holder's is never entered,
//     and holds the keys as one that nothing explains.
//   - Whether a block has an outgoing one is told apart from what it was: one
//     that is explained can still be dropped.

import {
  asArray,
  asBoolean,
  asEither,
  asMaybe,
  asNull,
  asNumber,
  asObject,
  asOptional,
  asString,
  type Cleaner
} from 'cleaners'

import { POOL_CURRENCIES, type PoolCurrency } from './currencies'
import type { EntryNote } from './escrow'

/** A signed whole number as text. */
const asSigned: Cleaner<string> = raw => {
  const text = asString(raw)
  if (!/^-?\d+$/.test(text)) throw new TypeError('Expected a whole number')
  return text
}

/** A time in seconds that a date can have. */
const asSeconds: Cleaner<number> = raw => {
  const seconds = asNumber(raw)
  if (Number.isNaN(new Date(seconds * 1000).getTime())) {
    throw new TypeError('Expected a time in seconds')
  }
  return seconds
}

const asTargets = asArray(asObject({ publicAddress: asOptional(asString) }))

/** A transaction as `get-transactions` lists it for one asset of a wallet. */
export const asWalletTx = asObject({
  txid: asString,
  /** Of this asset. The coin's has the network fee in it. */
  nativeAmount: asSigned,
  /** In this asset. */
  networkFee: asOptional(asSigned, '0'),
  /** For a token: the fee in the coin. */
  parentNetworkFee: asOptional(asSigned),
  date: asSeconds,
  blockHeight: asNumber,
  confirmations: asOptional(asEither(asString, asNumber)),
  isSend: asOptional(asBoolean, false),
  ourReceiveAddresses: asOptional(asArray(asString), () => []),
  spendTargets: asOptional(asTargets, () => []),
  savedAction: asOptional(asObject({ actionType: asString }).withRest)
})
export type WalletTx = ReturnType<typeof asWalletTx>

const asAsset = asObject({
  pluginId: asString,
  tokenId: asEither(asNull, asString),
  nativeAmount: asOptional(asString)
})
const asSwap = asMaybe(
  asObject({
    fromAsset: asAsset,
    toAsset: asAsset,
    payoutWalletId: asString
  })
)

export const isInBlock = (tx: WalletTx): boolean =>
  tx.blockHeight > 0 &&
  tx.confirmations !== 'dropped' &&
  tx.confirmations !== 'failed'

/**
 * Whether a phone's file of it was read. An empty list counts as no file: it is
 * what shows with none, and a file that has one cannot be told from that.
 */
export const hasFile = (tx: WalletTx): boolean =>
  tx.savedAction != null || tx.spendTargets.length > 0

/** An EVM address is written in any case. */
export const plainAddress = (address: string): string =>
  address.startsWith('0x') ? address.toLowerCase() : address

const currencyOfAsset = (
  pluginId: string,
  tokenId: string | null
): PoolCurrency | undefined =>
  POOL_CURRENCIES.find(
    item => item.pluginId === pluginId && item.tokenId === tokenId
  )

const coinOf = (pluginId: string): PoolCurrency => {
  const coin = currencyOfAsset(pluginId, null)
  if (coin == null) throw new Error(`No coin of ${pluginId}`)
  return coin
}

/** What the peer showed of a wallet, for one currency. */
export interface WalletRows {
  walletId: string
  currency: PoolCurrency
  isLeased: boolean
  txs: WalletTx[]
  /** The txids of a leased wallet's that may be another holder's. */
  unclear: Set<string>
}

/** A funded one-run key. */
export interface SweepableKey {
  n: number
  currency: string
  /** What was paid to it. */
  paid: string
  /** The sweep that is known already. */
  sweep?: { txid: string; inBlock: boolean }
}

export interface TxFacts {
  /** Whether each of those wallets was read. */
  isWhole: boolean
  /** Of every escrowed and leased wallet, since the scenario began. */
  rows: WalletRows[]
  /** The names of the currencies that the pool holds. */
  currencies: Set<string>
  /** The addresses of those wallets, as `plainAddress` has them. */
  addresses: Set<string>
  /** The txids of the pool's payments: into the wallets, and out of a leased one. */
  poolTxids: Set<string>
  /** The currencies of a payment that nobody knows the txid of. */
  unsure: Set<string>
  keys: SweepableKey[]
}

/** An outgoing transaction that the output has to tell of. */
export interface OddTx {
  txid: string
  currency: string
  date: string
  /** What the phone saved it as, if that was read. */
  savedType?: string
  /** Whether what the phone saved was read. */
  isFileRead: boolean
  /** Whether it may be another holder's, of a leased wallet. */
  isUnclear: boolean
  /** Whether it holds the keys. */
  isHeld: boolean
  /** The wallets that show it. */
  walletIds: string[]
}

export interface TxMeaning {
  entries: EntryNote[]
  /**
   * What left each wallet, each fee once, less what came in beside the pool's
   * payments: by the wallet, and then by currency.
   */
  left: Map<string, Record<string, string>>
  /** The phone's sweep of a one-run key, by the key's number. */
  sweeps: Map<number, { txid: string; inBlock: boolean }>
  odd: OddTx[]
  /** The wallets that swaps pay. */
  payouts: Array<{ walletId: string; pluginId: string }>
  /** The currencies in which an incoming transaction may be a key's sweep. */
  maybeSweeps: Set<string>
}

interface Side {
  walletId: string
  currency: PoolCurrency
  isLeased: boolean
  isUnclear: boolean
  tx: WalletTx
  /** What moved, the network fee left out. */
  amount: bigint
}

/** One transaction of a chain, with each row that shows it. */
interface ChainTx {
  txid: string
  pluginId: string
  sides: Side[]
  /** The wallet that sent it, or none for an incoming one. */
  sender?: string
  feeNative: string
  /** In seconds. */
  date: number
  /** What the phone saved, from the sender's rows. */
  action?: { actionType: string }
  targets: string[]
  isFileRead: boolean
  /** No wallet that shows it says that it is the scenario's. */
  isUnclear: boolean
}

const ZERO = BigInt(0)
const plain = (amount: string): string => amount.replace('-', '')

/** Puts the rows of one transaction together. */
function chainTxs(rows: WalletRows[]): ChainTx[] {
  const groups = new Map<string, Side[]>()
  for (const { walletId, currency, isLeased, txs, unclear } of rows) {
    for (const tx of txs) {
      const key = `${currency.pluginId} ${tx.txid}`
      const sides = groups.get(key) ?? []
      sides.push({
        walletId,
        currency,
        isLeased,
        isUnclear: unclear.has(tx.txid),
        tx,
        amount: BigInt(tx.nativeAmount)
      })
      groups.set(key, sides)
    }
  }
  return [...groups.values()]
    .map((sides): ChainTx => {
      const isOut = ({ tx, amount }: Side): boolean =>
        amount < ZERO || (tx.isSend && amount === ZERO)
      const sent = sides.find(isOut)
      const { tx, currency } = sent ?? sides[0]
      const own = sides.filter(side => side.walletId === sent?.walletId)
      const coin = own.find(side => side.currency.tokenId == null)
      const feeNative = plain(
        coin?.tx.networkFee ??
          own.find(side => side.tx.parentNetworkFee != null)?.tx
            .parentNetworkFee ??
          '0'
      )
      // A coin's amount has the fee in it, and only the sender's paid it:
      if (coin != null) coin.amount += BigInt(feeNative)
      return {
        txid: tx.txid,
        pluginId: currency.pluginId,
        sides,
        sender: sent?.walletId,
        feeNative,
        date: tx.date,
        action: own.find(side => side.tx.savedAction != null)?.tx.savedAction,
        targets: (
          own.find(side => side.tx.spendTargets.length > 0)?.tx.spendTargets ??
          []
        ).map(({ publicAddress = '' }) => plainAddress(publicAddress)),
        isFileRead: own.some(side => hasFile(side.tx)),
        isUnclear: sides.every(side => side.isUnclear)
      }
    })
    .sort((a, b) => a.date - b.date)
}

/**
 * Whether an amount that came in is the sweep of a one-run key: all that was
 * paid to the key, less the sweep's own fee. It had one payment.
 */
const isWholeSweep = (side: Side, { paid }: SweepableKey): boolean =>
  side.amount + BigInt(plain(side.tx.networkFee)) === BigInt(paid)

/** Whether nothing more can come of an outgoing transaction that is no swap. */
function isExplained(tx: ChainTx, addresses: Set<string>): boolean {
  if (tx.isUnclear) return false
  const left = tx.sides.filter(({ amount }) => amount < ZERO)
  if (tx.action != null) {
    // The one saved type that holds nothing, and only when no more than the
    // fee left with it:
    return tx.action.actionType === 'tokenApproval' && left.length === 0
  }
  const cameIn = ({ walletId, currency, amount }: Side): boolean => {
    const arrived = tx.sides
      .filter(
        side =>
          side.walletId !== walletId &&
          side.currency === currency &&
          side.amount > ZERO
      )
      .reduce((sum, side) => sum + side.amount, ZERO)
    return arrived >= -amount
  }
  return (
    (left.length > 0 && left.every(cameIn)) ||
    (tx.targets.length > 0 &&
      tx.targets.every(address => addresses.has(address)))
  )
}

/** Tells what the transactions mean. */
export function meaningOf(facts: TxFacts): TxMeaning {
  const { isWhole, currencies, addresses, poolTxids, unsure } = facts
  const all = chainTxs(facts.rows)
  const out: TxMeaning = {
    entries: [],
    left: new Map(),
    sweeps: new Map(),
    odd: [],
    payouts: [],
    maybeSweeps: new Set()
  }
  const dateOf = ({ date }: ChainTx): string =>
    new Date(date * 1000).toISOString()

  const outgoing = all.filter(
    ({ sender, txid }) => sender != null && !poolTxids.has(txid)
  )
  const addLeft = (
    walletId: string,
    { currency }: PoolCurrency,
    amount: bigint
  ): void => {
    if (amount === ZERO) return
    const left = out.left.get(walletId) ?? {}
    left[currency] = String(BigInt(left[currency] ?? '0') + amount)
    out.left.set(walletId, left)
  }
  for (const { walletId, currency, txs } of facts.rows) {
    const sum = txs
      .filter(({ txid }) => !poolTxids.has(txid))
      .reduce((sum, tx) => sum - BigInt(tx.nativeAmount), ZERO)
    addLeft(walletId, currency, sum)
  }
  for (const { sender = '', sides, pluginId, feeNative } of outgoing) {
    // The coin's own row has the fee in its amount. With none, the token's rows
    // each name the same one:
    const hasCoin = sides.some(
      ({ walletId, currency }) =>
        walletId === sender && currency.tokenId == null
    )
    if (!hasCoin) addLeft(sender, coinOf(pluginId), BigInt(feeNative))
  }
  const incoming = all.filter(
    ({ sender, isUnclear }) => sender == null && !isUnclear
  )
  const swapOf = ({ action }: ChainTx): ReturnType<typeof asSwap> =>
    action?.actionType === 'swap' ? asSwap(action) : undefined
  const isUnexplained = new Map(
    outgoing
      .filter(tx => swapOf(tx) == null)
      .map(tx => [tx, !isExplained(tx, addresses)])
  )
  const anyUnexplained = [...isUnexplained.values()].includes(true)

  /** Each wallet that shows it can be the first to know its block. */
  const hasBlock = ({ sides }: ChainTx): boolean =>
    sides.some(side => isInBlock(side.tx))

  /** The incoming transactions that are something else already. */
  const taken = new Set<string>(poolTxids)
  for (const { sweep } of facts.keys) if (sweep != null) taken.add(sweep.txid)
  const unswept = (currency: string): SweepableKey[] =>
    facts.keys.filter(key => key.currency === currency && key.sweep == null)

  /**
   * Enters what is no swap between two currencies of the pool. `isOver` says
   * that nothing more comes of it.
   */
  const enterSend = (tx: ChainTx, isOver: boolean, isSwap = false): void => {
    const coin = coinOf(tx.pluginId)
    const left = tx.sides.filter(({ amount }) => amount < ZERO)
    const main =
      left.find(
        ({ currency }) =>
          currency.tokenId != null && currencies.has(currency.currency)
      ) ?? left.find(({ currency }) => currency.tokenId == null)
    const currency = (main?.currency ?? coin).currency
    const inBlock = hasBlock(tx)
    const isOdd = !isOver || isSwap
    const savedType = isOdd ? tx.action?.actionType : undefined
    const spreadMissing = isOdd && (savedType != null || !tx.isFileRead)
    out.entries.push({
      kind: 'send',
      currency,
      nativeAmount: String(-(main?.amount ?? ZERO)),
      txid: tx.txid,
      feeNative: tx.feeNative,
      date: dateOf(tx),
      state: tx.isUnclear ? 'unclear' : 'waiting',
      inBlock,
      explained: isOver,
      ...(spreadMissing ? { spreadMissing } : {}),
      ...(savedType == null ? {} : { savedType })
    })
    if (!isOdd) return
    out.odd.push({
      txid: tx.txid,
      currency,
      date: dateOf(tx),
      savedType,
      isFileRead: tx.isFileRead,
      isUnclear: tx.isUnclear,
      isHeld: !isOver || !inBlock,
      walletIds: [...new Set(tx.sides.map(({ walletId }) => walletId))]
    })
  }

  // The oldest first, so that of two swaps the later one is the one that waits:
  let allPaidOut = true
  for (const tx of outgoing) {
    const swap = swapOf(tx)
    if (swap == null) {
      enterSend(tx, isUnexplained.get(tx) !== true)
      continue
    }
    const { fromAsset, toAsset, payoutWalletId } = swap
    out.payouts.push({ walletId: payoutWalletId, pluginId: toAsset.pluginId })
    const from = currencyOfAsset(fromAsset.pluginId, fromAsset.tokenId)
    const to = currencyOfAsset(toAsset.pluginId, toAsset.tokenId)
    const paid = ({ sides }: ChainTx): Side | undefined =>
      sides.find(
        side =>
          side.walletId === payoutWalletId &&
          side.currency === to &&
          side.amount > ZERO &&
          isInBlock(side.tx)
      )
    let payout = paid(tx)
    if (
      payout == null &&
      isWhole &&
      to != null &&
      !anyUnexplained &&
      !unsure.has(to.currency) &&
      unswept(to.currency).length === 0
    ) {
      const other = incoming.find(
        item =>
          !taken.has(item.txid) && item.date >= tx.date && paid(item) != null
      )
      if (other != null) {
        payout = paid(other)
        taken.add(other.txid)
      }
    }
    const payoutSeen = payout != null
    if (!payoutSeen) allPaidOut = false

    const row = tx.sides.find(
      ({ currency, amount }) => currency === from && amount < ZERO
    )
    const nativeAmount = row == null ? undefined : String(-row.amount)
    const received = payout?.amount.toString() ?? toAsset.nativeAmount
    if (
      from == null ||
      to == null ||
      nativeAmount == null ||
      received == null ||
      !/^\d+$/.test(received) ||
      ![from, to].every(({ currency }) => currencies.has(currency))
    ) {
      enterSend(tx, payoutSeen, true)
      continue
    }
    out.entries.push({
      kind: 'swap',
      currency: from.currency,
      nativeAmount,
      txid: tx.txid,
      feeNative: tx.feeNative,
      received: { currency: to.currency, nativeAmount: received },
      date: dateOf(tx),
      state: 'waiting',
      inBlock: hasBlock(tx),
      payoutSeen
    })
  }

  /**
   * The wallet's row of a sweep of a key of a currency. A leased wallet can get
   * money of an earlier holder's, so none is ever a sweep's.
   */
  const sweptInto = (tx: ChainTx, currency: string): Side | undefined =>
    tx.sides.find(
      side =>
        side.currency.currency === currency &&
        side.amount > ZERO &&
        !side.isLeased
    )
  const enterSweep = (key: SweepableKey, tx: ChainTx, side: Side): void => {
    const inBlock = isInBlock(side.tx) || key.sweep?.inBlock === true
    out.sweeps.set(key.n, { txid: tx.txid, inBlock })
    out.entries.push({
      kind: 'send',
      currency: key.currency,
      nativeAmount: side.amount.toString(),
      txid: tx.txid,
      feeNative: plain(side.tx.networkFee),
      date: dateOf(tx),
      state: 'waiting',
      inBlock,
      explained: true
    })
  }
  for (const key of facts.keys) {
    if (key.sweep == null) continue
    const { txid } = key.sweep
    const tx = incoming.find(item => item.txid === txid)
    const side = tx == null ? undefined : sweptInto(tx, key.currency)
    if (tx != null && side != null) enterSweep(key, tx, side)
  }
  for (const currency of new Set(facts.keys.map(key => key.currency))) {
    const keys = unswept(currency)
    if (keys.length === 0) continue
    const found = incoming.filter(
      tx => !taken.has(tx.txid) && sweptInto(tx, currency) != null
    )
    if (found.length === 0) continue
    // It may be a payout or a refund of something else, or another key's:
    const [side] = found.flatMap(tx => sweptInto(tx, currency) ?? [])
    const canBeOnlyThat =
      isWhole &&
      found.length === 1 &&
      keys.length === 1 &&
      allPaidOut &&
      !anyUnexplained &&
      !unsure.has(currency) &&
      isWholeSweep(side, keys[0])
    if (canBeOnlyThat) {
      enterSweep(keys[0], found[0], side)
    } else {
      out.maybeSweeps.add(currency)
    }
  }
  return out
}
