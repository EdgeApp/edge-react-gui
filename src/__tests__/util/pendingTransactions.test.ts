import { describe, expect, it } from '@jest/globals'
import type {
  EdgeCurrencyWallet,
  EdgeTokenId,
  EdgeTransaction
} from 'edge-core-js'

import {
  findPendingTransaction,
  hasPendingTransaction,
  isPendingTransaction,
  isPendingTransactionError
} from '../../util/pendingTransactions'

const makeTx = (
  txid: string,
  date: number,
  confirmations: EdgeTransaction['confirmations'],
  nonceUsed?: string
): EdgeTransaction =>
  ({
    txid,
    date,
    confirmations,
    otherParams: nonceUsed == null ? undefined : { nonceUsed }
  } as unknown as EdgeTransaction)

const makeWallet = (
  histories: Map<EdgeTokenId, EdgeTransaction[] | Error>,
  enabledTokenIds: string[] = ['usdc']
): { wallet: EdgeCurrencyWallet; reads: EdgeTokenId[] } => {
  const reads: EdgeTokenId[] = []
  let reading = false
  const wallet = {
    enabledTokenIds,
    balanceMap: new Map([...histories.keys()].map(id => [id, '0'])),
    currencyConfig: { allTokens: { usdc: {}, usdt: {} } },
    getTransactions: async (opts: { tokenId: EdgeTokenId }) => {
      expect(reading).toBe(false)
      reading = true
      await Promise.resolve()
      reading = false
      reads.push(opts.tokenId)
      const reply = histories.get(opts.tokenId) ?? []
      if (reply instanceof Error) throw reply
      return reply
    }
  } as unknown as EdgeCurrencyWallet
  return { wallet, reads }
}

describe('isPendingTransaction', () => {
  it('counts only transactions that can still be mined', () => {
    const states: Array<EdgeTransaction['confirmations']> = [
      'unconfirmed',
      0,
      1,
      'confirmed',
      'dropped',
      'failed',
      undefined
    ]
    expect(
      states.filter(state => isPendingTransaction(makeTx('tx', 1, state)))
    ).toEqual(['unconfirmed', 0])
  })
})

describe('findPendingTransaction', () => {
  it('finds a transaction on a disabled token', async () => {
    const blocking = makeTx('blocking', 10, 'unconfirmed')
    const { wallet, reads } = makeWallet(
      new Map([
        [null, []],
        ['usdc', []],
        ['usdt', [blocking]],
        ['removed-custom-token', []]
      ])
    )
    expect(await findPendingTransaction(wallet)).toEqual({ blocking })
    expect(reads).toEqual([null, 'usdc', 'usdt'])
  })

  it('picks the lowest nonce over the earliest date', async () => {
    const accelerated = makeTx('accelerated', 30, 'unconfirmed', '9')
    const { wallet } = makeWallet(
      new Map([
        [null, [makeTx('next', 20, 'unconfirmed', '10')]],
        ['usdc', [accelerated, makeTx('relayed', 1, 'unconfirmed')]]
      ])
    )
    const { blocking } = await findPendingTransaction(wallet)
    expect(blocking).toBe(accelerated)
  })

  it('picks the earliest date when no nonce is known', async () => {
    const oldest = makeTx('oldest', 10, 0)
    const { wallet } = makeWallet(
      new Map([
        [null, [makeTx('newer', 20, 0)]],
        ['usdc', [makeTx('failed', 2, 'failed'), oldest]]
      ])
    )
    const { blocking } = await findPendingTransaction(wallet)
    expect(blocking).toBe(oldest)
  })

  it('looks past an asset that fails to load, and says so', async () => {
    const loadError = new Error('No history')
    const blocking = makeTx('blocking', 10, 'unconfirmed')
    const { wallet } = makeWallet(
      new Map<EdgeTokenId, EdgeTransaction[] | Error>([
        [null, loadError],
        ['usdc', [blocking]]
      ])
    )
    expect(await findPendingTransaction(wallet)).toEqual({
      blocking,
      loadError
    })
  })
})

describe('hasPendingTransaction', () => {
  const loadError = new Error('No history')
  const pending = makeTx('pending', 10, 'unconfirmed')
  const dropped = makeTx('dropped', 10, 'dropped')

  it('stops at the given asset when it has one', async () => {
    const { wallet, reads } = makeWallet(new Map([['usdc', [pending]]]))
    expect(await hasPendingTransaction(wallet, 'usdc')).toBe(true)
    expect(reads).toEqual(['usdc'])
  })

  it('looks at every asset before it says no', async () => {
    const { wallet, reads } = makeWallet(
      new Map([
        ['usdc', [dropped]],
        ['usdt', []]
      ])
    )
    expect(await hasPendingTransaction(wallet, 'usdc')).toBe(false)
    expect(reads).toEqual(['usdc', null, 'usdt'])
  })

  it('finds one past an asset that fails to load', async () => {
    const { wallet } = makeWallet(
      new Map<EdgeTokenId, EdgeTransaction[] | Error>([
        [null, loadError],
        ['usdc', [pending]]
      ])
    )
    expect(await hasPendingTransaction(wallet, null)).toBe(true)
  })

  it('throws when it could not read every asset', async () => {
    const { wallet } = makeWallet(
      new Map<EdgeTokenId, EdgeTransaction[] | Error>([
        [null, loadError],
        ['usdc', [dropped]]
      ])
    )
    await expect(hasPendingTransaction(wallet, null)).rejects.toBe(loadError)
  })
})

describe('isPendingTransactionError', () => {
  it('knows the refusal the engine gives', () => {
    expect(
      isPendingTransactionError(new Error('Unexpected pending transactions'))
    ).toBe(true)
    expect(isPendingTransactionError(new Error('Rescanning'))).toBe(false)
    expect(isPendingTransactionError(undefined)).toBe(false)
  })
})
