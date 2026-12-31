import { describe, expect, it, jest } from '@jest/globals'
import { act, renderHook } from '@testing-library/react-native'
import type {
  EdgeCurrencyWallet,
  EdgeTokenId,
  EdgeTransaction
} from 'edge-core-js'

import { useTransactionList } from '../../hooks/useTransactionList'

jest.mock('../../components/services/AirshipInstance', () => ({
  showError: jest.fn()
}))

const makeTx = (
  txid: string,
  date: number,
  tokenId: EdgeTokenId = null,
  nativeAmount: string = '0'
): EdgeTransaction =>
  ({ txid, date, tokenId, nativeAmount } as unknown as EdgeTransaction)

describe('useTransactionList', () => {
  const setup = async (): Promise<{
    change: (txs: EdgeTransaction[]) => Promise<void>
    countStreams: () => number
    getTxs: () => EdgeTransaction[]
    getRenders: () => number
  }> => {
    const listeners = new Map<string, (txs: EdgeTransaction[]) => void>()
    const streamTransactions = jest.fn(async function* () {
      yield [makeTx('b', 20), makeTx('a', 10)]
    })
    const wallet = {
      on: (name: string, f: (txs: EdgeTransaction[]) => void) => {
        listeners.set(name, f)
        return () => {}
      },
      streamTransactions
    } as unknown as EdgeCurrencyWallet

    let renders = 0
    const { result } = renderHook(() => {
      ++renders
      return useTransactionList(wallet, null)
    })
    await act(async () => {})
    return {
      change: async txs => {
        await act(async () => {
          listeners.get('transactionsChanged')?.(txs)
        })
      },
      countStreams: () => streamTransactions.mock.calls.length,
      getTxs: () => result.current.transactions,
      getRenders: () => renders
    }
  }

  it("ignores changes to the wallet's other assets", async () => {
    const list = await setup()
    expect(list.getTxs().map(tx => tx.txid)).toEqual(['b', 'a'])
    const renders = list.getRenders()

    // One this list does not have, and the token half of one it does:
    await list.change([makeTx('c', 30, 'token'), makeTx('b', 20, 'token')])
    expect(list.countStreams()).toBe(1)
    expect(list.getRenders()).toBe(renders)
  })

  it('overlays a change to a transaction it has', async () => {
    const list = await setup()
    await list.change([makeTx('b', 20, null, '5')])
    expect(list.countStreams()).toBe(1)
    expect(list.getTxs().map(tx => tx.nativeAmount)).toEqual(['5', '0'])
  })

  it('starts over for a recent transaction it does not have', async () => {
    const list = await setup()
    await list.change([makeTx('c', 30)])
    expect(list.countStreams()).toBe(2)
  })
})
