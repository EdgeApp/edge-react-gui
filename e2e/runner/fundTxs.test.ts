import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { asWalletTx, meaningOf, type TxFacts, type TxMeaning } from './fundTxs'
import { currency } from './test/fakeFundedPeer'

const ADDRESSES = { ltc: 'Ltc', ltc2: 'Ltc2', btc: 'Btc', base: '0xba5e' }

/** One row of a wallet, such as `{ ltc: 'litecoin', ... }` says. */
interface RowSpec {
  wallet: string
  currency: string
  txid: string
  amount: number
  fee?: number
  /** For a token's row: the fee in the coin. */
  parentFee?: number
  /** In seconds. */
  at?: number
  height?: number
  confirmations?: string
  isLeased?: boolean
  isUnclear?: boolean
  savedAction?: object
  targets?: string[]
}

const meaning = (rows: RowSpec[], facts: Partial<TxFacts> = {}): TxMeaning =>
  meaningOf({
    isWhole: true,
    rows: rows.map(row => {
      const { wallet, txid, amount, fee = 0, at = 100, height = 5 } = row
      return {
        walletId: wallet,
        currency: currency(row.currency),
        isLeased: row.isLeased === true,
        unclear: new Set(row.isUnclear === true ? [txid] : []),
        txs: [
          asWalletTx({
            txid,
            nativeAmount: String(amount),
            networkFee: String(fee),
            parentNetworkFee:
              row.parentFee == null ? undefined : String(row.parentFee),
            date: at,
            blockHeight: height,
            confirmations: row.confirmations,
            isSend: amount < 0,
            savedAction: row.savedAction,
            spendTargets: (row.targets ?? []).map(publicAddress => ({
              publicAddress
            }))
          })
        ]
      }
    }),
    currencies: new Set(['litecoin', 'bitcoin', 'base', 'base-usdc']),
    addresses: new Set(Object.values(ADDRESSES)),
    poolTxids: new Set(),
    unsure: new Set(),
    keys: [],
    ...facts
  })

const swapOf = (from: string, to: string, payoutWalletId: string): object => {
  const asset = (name: string, nativeAmount: string): object => {
    const { pluginId, tokenId } = currency(name)
    return { pluginId, tokenId, nativeAmount }
  }
  return {
    actionType: 'swap',
    payoutWalletId,
    fromAsset: asset(from, '1000'),
    toAsset: asset(to, '900')
  }
}

describe('the payout of a swap', () => {
  const swap: RowSpec = {
    ...{ wallet: 'ltc', currency: 'litecoin', txid: 'swap1' },
    ...{ amount: -1010, fee: 10, at: 100 },
    savedAction: swapOf('litecoin', 'bitcoin', 'btc')
  }
  const payout: RowSpec = {
    ...{ wallet: 'btc', currency: 'bitcoin', txid: 'in1' },
    ...{ amount: 880, at: 200 }
  }
  const seen = (over: Partial<RowSpec>): boolean | undefined =>
    meaning([swap, { ...payout, ...over }]).entries[0].payoutSeen

  it('is one that came in later, in a block, at its own wallet', () => {
    assert.equal(seen({}), true)
    assert.equal(seen({ at: 100 }), true)
    assert.equal(seen({ at: 99 }), false)
    assert.equal(seen({ height: 0 }), false)
    assert.equal(seen({ wallet: 'btc2' }), false)
    assert.equal(seen({ currency: 'litecoin' }), false)
  })

  it('is never what may be for another holder of a leased wallet', () => {
    assert.equal(seen({ isLeased: true }), true)
    assert.equal(seen({ isLeased: true, isUnclear: true }), false)
  })

  it('can be in the transaction of the swap itself', () => {
    const wallet = { wallet: 'base', txid: 'swap1' }
    const savedAction = swapOf('base', 'base-usdc', 'base')
    const { entries, odd } = meaning(
      [
        {
          ...{ ...wallet, currency: 'base', amount: -1005, fee: 5 },
          savedAction
        },
        { ...wallet, currency: 'base-usdc', amount: 870 }
      ],
      // Nothing that only another transaction would need is asked of it:
      { isWhole: false }
    )
    assert.equal(entries.length, 1)
    const [entry] = entries
    assert.deepEqual(
      [entry.kind, entry.currency, entry.nativeAmount, entry.feeNative],
      ['swap', 'base', '1000', '5']
    )
    assert.deepEqual(entry.received, {
      ...{ currency: 'base-usdc', nativeAmount: '870' }
    })
    assert.equal(entry.payoutSeen, true)
    assert.deepEqual(odd, [])
  })
})

describe('the sweep of a one-run key', () => {
  const key = { n: 3, currency: 'litecoin', paid: '9000' }
  const sweep: RowSpec = {
    ...{ wallet: 'ltc', currency: 'litecoin', txid: 'in1' },
    ...{ amount: 8000, fee: 1000 }
  }
  const sweeps = (
    rows: RowSpec[],
    facts: Partial<TxFacts> = {}
  ): { noted: unknown; isMaybe: boolean } => {
    const { sweeps, maybeSweeps } = meaning(rows, { keys: [key], ...facts })
    return { noted: sweeps.get(3), isMaybe: maybeSweeps.has('litecoin') }
  }
  const noted = { noted: { txid: 'in1', inBlock: true }, isMaybe: false }
  const maybe = { noted: undefined, isMaybe: true }

  it('is one payment that can be nothing else, and brings what the key had', () => {
    assert.deepEqual(sweeps([sweep]), noted)
    // More than it was paid, or less than all of it but the fee:
    for (const amount of [7_000_000, 9000, 8001, 7999, 1]) {
      assert.deepEqual(sweeps([{ ...sweep, amount }]), maybe, String(amount))
    }
    // An earlier holder's money can arrive there:
    for (const named of [{}, { isUnclear: true }]) {
      assert.deepEqual(sweeps([{ ...sweep, isLeased: true, ...named }]), {
        ...{ noted: undefined, isMaybe: false }
      })
    }
  })

  it('is not told beside what nobody can explain', () => {
    const odd: RowSpec = {
      ...{ wallet: 'btc', currency: 'bitcoin', txid: 'odd1', amount: -5 }
    }
    assert.deepEqual(sweeps([sweep, odd]), maybe)
    assert.deepEqual(
      sweeps([sweep, { ...odd, isLeased: true, isUnclear: true }]),
      maybe
    )
    // Nor beside a payment of the pool's whose txid nobody knows:
    assert.deepEqual(sweeps([sweep], { unsure: new Set(['litecoin']) }), maybe)
    assert.deepEqual(sweeps([sweep], { unsure: new Set(['bitcoin']) }), noted)
  })

  it('tells whether a block has it', () => {
    assert.deepEqual(sweeps([{ ...sweep, height: 0 }]), {
      ...{ noted: { txid: 'in1', inBlock: false }, isMaybe: false }
    })
    const named = { ...key, sweep: { txid: 'in1', inBlock: false } }
    const { sweeps: told, entries } = meaning([{ ...sweep, height: 0 }], {
      keys: [named]
    })
    assert.deepEqual(told.get(3), { txid: 'in1', inBlock: false })
    assert.equal(entries[0].inBlock, false)
  })
})

describe('what explains a send', () => {
  const sent: RowSpec = {
    ...{ wallet: 'ltc', currency: 'litecoin', txid: 'send1' },
    ...{ amount: -510, fee: 10 }
  }
  const explained = (...rows: RowSpec[]): boolean | undefined =>
    meaning(rows).entries[0].explained
  const arrives: RowSpec = {
    ...{ wallet: 'ltc2', currency: 'litecoin', txid: 'send1', amount: 500 }
  }

  it('is that each address it pays is an own one', () => {
    const { ltc2, btc } = ADDRESSES
    assert.equal(explained(sent), false)
    assert.equal(explained({ ...sent, targets: [ltc2] }), true)
    assert.equal(explained({ ...sent, targets: [ltc2, btc] }), true)
    assert.equal(explained({ ...sent, targets: [ltc2, 'Outside'] }), false)
  })

  it('is that all of it came in at an own wallet', () => {
    assert.equal(explained(sent, arrives), true)
    assert.equal(explained(sent, { ...arrives, amount: 499 }), false)
  })

  it('is never so for a saved type, wherever it went', () => {
    const targets = [ADDRESSES.ltc2]
    for (const actionType of ['swapSend', 'stake', 'fiat', 'tokenApproval']) {
      const saved = { ...sent, savedAction: { actionType } }
      assert.equal(explained({ ...saved, targets }), false, actionType)
      assert.equal(explained(saved, arrives), false, actionType)
    }
  })

  it('is never so for what may be of another holder of a leased wallet', () => {
    const leased = { ...sent, isLeased: true, isUnclear: true }
    const { entries, odd } = meaning([{ ...leased, targets: ['Ltc2'] }])
    assert.deepEqual(
      [entries[0].state, entries[0].explained],
      ['unclear', false]
    )
    assert.deepEqual([odd[0].isUnclear, odd[0].isHeld], [true, true])
    // An own wallet that shows it too says that it is the scenario's:
    const [moved] = meaning([leased, arrives]).entries
    assert.deepEqual([moved.state, moved.explained], ['waiting', true])
  })
})

describe('a transaction of a chain', () => {
  it('has the fee that a lone row of a token names', () => {
    const [entry] = meaning([
      {
        ...{ wallet: 'base', currency: 'base-usdc', txid: 'token1' },
        ...{ amount: -20, parentFee: 7, targets: [ADDRESSES.base] }
      }
    ]).entries
    assert.deepEqual(
      [entry.currency, entry.nativeAmount, entry.feeNative],
      ['base-usdc', '20', '7']
    )
  })

  it('counts its fee once in what left the coin, whichever rows show it', () => {
    const token: RowSpec = {
      wallet: 'base',
      currency: 'base-usdc',
      txid: 'token1',
      amount: -20,
      parentFee: 7
    }
    const coin: RowSpec = {
      wallet: 'base',
      currency: 'base',
      txid: 'token1',
      amount: -7,
      fee: 7
    }
    const leftOf = (...rows: RowSpec[]): unknown =>
      meaning(rows).left.get('base')
    assert.deepEqual(leftOf(token), { 'base-usdc': '20', base: '7' })
    assert.deepEqual(leftOf(token, coin), { 'base-usdc': '20', base: '7' })
    assert.deepEqual(leftOf(token, { ...token, txid: 'token2' }, coin), {
      'base-usdc': '40',
      base: '14'
    })
    // What came in cost the wallet nothing:
    assert.deepEqual(leftOf({ ...token, amount: 20 }), { 'base-usdc': '-20' })
  })

  it('is in no block when it was dropped, or failed in one', () => {
    const at = (confirmations?: string): boolean | undefined =>
      meaning([
        {
          ...{ wallet: 'ltc', currency: 'litecoin', txid: 'send1' },
          ...{ amount: -5, height: 7, confirmations }
        }
      ]).entries[0].inBlock
    assert.equal(at(), true)
    assert.equal(at('confirmed'), true)
    assert.equal(at('dropped'), false)
    assert.equal(at('failed'), false)
  })
})
