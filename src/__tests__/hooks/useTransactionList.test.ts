import { afterEach, describe, expect, it, jest } from '@jest/globals'
import { act, renderHook } from '@testing-library/react-native'
import type {
  EdgeCurrencyWallet,
  EdgeStreamTransactionOptions,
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
  afterEach(() => {
    jest.useRealTimers()
  })

  const setup = async (): Promise<{
    change: (txs: EdgeTransaction[]) => Promise<void>
    countStreams: () => number
    getTxs: () => EdgeTransaction[]
    getRenders: () => number
    search: (searchString: string) => Promise<void>
  }> => {
    const listeners = new Map<string, (txs: EdgeTransaction[]) => void>()
    const streamTransactions = jest.fn(async function* (
      opts: EdgeStreamTransactionOptions
    ) {
      yield opts.searchString === ''
        ? [makeTx('b', 20), makeTx('a', 10)]
        : [makeTx(`found ${opts.searchString}`, 5)]
    })
    const wallet = {
      on: (name: string, f: (txs: EdgeTransaction[]) => void) => {
        listeners.set(name, f)
        return () => {}
      },
      streamTransactions
    } as unknown as EdgeCurrencyWallet

    let renders = 0
    const { result, rerender } = renderHook(
      ({ searchString }: { searchString: string }) => {
        ++renders
        return useTransactionList(wallet, null, { searchString })
      },
      { initialProps: { searchString: '' } }
    )
    await act(async () => {})
    return {
      change: async txs => {
        await act(async () => {
          listeners.get('transactionsChanged')?.(txs)
        })
      },
      countStreams: () => streamTransactions.mock.calls.length,
      getTxs: () => result.current.transactions,
      getRenders: () => renders,
      search: async searchString => {
        await act(async () => {
          rerender({ searchString })
        })
      }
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

  it('starts over twice for a batch that comes as many events', async () => {
    jest.useFakeTimers()
    const list = await setup()
    // The stream never has these, as when the spam filter hides them:
    for (let i = 0; i < 20; ++i) {
      await list.change([makeTx(`hidden${i}`, 30 + i)])
      await act(async () => {
        jest.advanceTimersByTime(100)
      })
    }
    expect(list.countStreams()).toBe(2)

    await act(async () => {
      jest.advanceTimersByTime(1000)
    })
    expect(list.countStreams()).toBe(3)
  })

  it('drops a waiting restart when the search changes', async () => {
    jest.useFakeTimers()
    const list = await setup()
    await list.change([makeTx('c', 30)])
    await list.change([makeTx('d', 40)])
    expect(list.countStreams()).toBe(2)

    await list.search('coffee')
    expect(list.countStreams()).toBe(3)
    await act(async () => {
      jest.advanceTimersByTime(1000)
    })
    expect(list.countStreams()).toBe(3)
    expect(list.getTxs().map(tx => tx.txid)).toEqual(['found coffee'])
  })

  it('shows a change at once while a restart waits', async () => {
    const list = await setup()
    await list.change([makeTx('c', 30)])
    await list.change([makeTx('d', 40), makeTx('b', 20, null, '5')])
    expect(list.countStreams()).toBe(2)
    expect(list.getTxs().map(tx => tx.nativeAmount)).toEqual(['5', '0'])
  })
})
