import { describe, expect, it, jest } from '@jest/globals'
import { act, renderHook } from '@testing-library/react-native'
import type {
  EdgeCurrencyWallet,
  EdgeTokenId,
  EdgeTransaction
} from 'edge-core-js'

import { usePendingTxWarning } from '../../hooks/usePendingTxWarning'

jest.useRealTimers()

const USDC = 'a0b86991c6218b36c1d19d4a2e9eb0ce3606eb48'

type Row = Pick<
  EdgeTransaction,
  'confirmations' | 'date' | 'isSend' | 'tokenId' | 'txid'
>

interface FakeWallet {
  wallet: EdgeCurrencyWallet
  /** Changes the stored rows without an event */
  setRows: (rows: Row[]) => void
  emit: (rows: Row[]) => Promise<void>
  /** Makes reads wait until `finishReads` */
  holdReads: () => void
  finishReads: () => Promise<void>
}

const makeRow = (
  tokenId: EdgeTokenId,
  confirmations: EdgeTransaction['confirmations'] = 'unconfirmed'
): Row => ({
  confirmations,
  date: 1,
  isSend: true,
  tokenId,
  txid: `tx-${String(tokenId)}`
})

const flush = async (): Promise<void> => {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, 10))
  })
}

const makeFakeWallet = (pluginId: string, rows: Row[]): FakeWallet => {
  let isHeld = false
  const waiting: Array<() => void> = []
  const listeners = new Set<(txs: Row[]) => void>()
  const fake = {
    balanceMap: new Map(),
    currencyConfig: { allTokens: { [USDC]: {} } },
    currencyInfo: { pluginId },
    enabledTokenIds: [USDC],
    getTransactions: async (params: { tokenId: EdgeTokenId }) => {
      // The answer is as old as the start of the read:
      const out = rows.filter(row => row.tokenId === params.tokenId)
      if (isHeld) {
        await new Promise<void>(resolve => {
          waiting.push(resolve)
        })
      }
      return out
    },
    on: (name: string, listener: (txs: Row[]) => void) => {
      if (name !== 'transactionsChanged') return () => {}
      listeners.add(listener)
      return () => listeners.delete(listener)
    }
  }
  return {
    // The hook only touches the parts above:
    wallet: fake as unknown as EdgeCurrencyWallet,
    setRows: next => {
      rows = next
    },
    emit: async changed => {
      await act(async () => {
        for (const listener of listeners) listener(changed)
      })
    },
    holdReads: () => {
      isHeld = true
    },
    finishReads: async () => {
      isHeld = false
      for (const resolve of waiting.splice(0)) resolve()
      await flush()
    }
  }
}

const isSendingRef = { current: false }

const watch = (
  wallet: EdgeCurrencyWallet
): ReturnType<
  typeof renderHook<
    ReturnType<typeof usePendingTxWarning>,
    { wallet: EdgeCurrencyWallet }
  >
> =>
  renderHook(
    (props: { wallet: EdgeCurrencyWallet }) =>
      usePendingTxWarning(props.wallet, null, isSendingRef),
    { initialProps: { wallet } }
  )

describe('usePendingTxWarning', () => {
  it('warns about a stored pending send and clears once it settles', async () => {
    const eth = makeFakeWallet('ethereum', [makeRow(null)])
    const { result, unmount } = watch(eth.wallet)
    await flush()
    expect(result.current.hasPendingTx).toBe(true)

    const settled = [makeRow(null, 'dropped')]
    eth.setRows(settled)
    await eth.emit(settled)
    await flush()
    expect(result.current.hasPendingTx).toBe(false)
    expect(result.current.settledNonce).toBe(1)
    unmount()
  })

  it('keeps a warning raised while an older check was running', async () => {
    const eth = makeFakeWallet('ethereum', [makeRow(null)])
    const { result, unmount } = watch(eth.wallet)
    await flush()

    // This check starts on a settled wallet:
    eth.setRows([])
    eth.holdReads()
    await eth.emit([])
    // A new pending token send arrives before the check ends:
    eth.setRows([makeRow(USDC)])
    await eth.emit([makeRow(USDC)])
    await eth.finishReads()
    expect(result.current.hasPendingTx).toBe(true)
    expect(result.current.settledNonce).toBe(0)
    unmount()
  })

  it('does not warn when the send settles during the first read', async () => {
    const eth = makeFakeWallet('ethereum', [makeRow(null)])
    eth.holdReads()
    const { result, unmount } = watch(eth.wallet)
    await flush()
    eth.setRows([])
    await eth.emit([makeRow(null, 'confirmed')])
    await eth.finishReads()
    expect(result.current.hasPendingTx).toBe(false)
    unmount()
  })

  it('ignores a refusal from a wallet the user has left', async () => {
    const eth = makeFakeWallet('ethereum', [])
    const btc = makeFakeWallet('bitcoin', [makeRow(null)])
    const { rerender, result, unmount } = watch(eth.wallet)
    await flush()
    rerender({ wallet: btc.wallet })
    await flush()
    act(() => {
      result.current.onSpendRefused(eth.wallet)
    })
    await flush()
    // Nor does a pending Bitcoin send block another one:
    expect(result.current.hasPendingTx).toBe(false)
    unmount()
  })

  it('checks again after a refusal that arrives late', async () => {
    const eth = makeFakeWallet('ethereum', [])
    const { result, unmount } = watch(eth.wallet)
    await flush()
    act(() => {
      result.current.onSpendRefused(eth.wallet)
    })
    expect(result.current.hasPendingTx).toBe(true)
    await flush()
    expect(result.current.hasPendingTx).toBe(false)
    expect(result.current.settledNonce).toBe(1)

    // The wallet still refuses, so the warning stays until something changes:
    act(() => {
      result.current.onSpendRefused(eth.wallet)
    })
    await flush()
    expect(result.current.hasPendingTx).toBe(true)
    expect(result.current.settledNonce).toBe(1)

    await eth.emit([])
    await flush()
    expect(result.current.hasPendingTx).toBe(false)
    unmount()
  })

  it('clears a refusal on a wallet without WalletConnect support', async () => {
    const fil = makeFakeWallet('filecoinfevm', [makeRow(null)])
    const { result, unmount } = watch(fil.wallet)
    await flush()
    act(() => {
      result.current.onSpendRefused(fil.wallet)
    })
    await flush()
    expect(result.current.hasPendingTx).toBe(true)

    fil.setRows([makeRow(null, 'confirmed')])
    await fil.emit([makeRow(null, 'confirmed')])
    await flush()
    expect(result.current.hasPendingTx).toBe(false)
    expect(result.current.settledNonce).toBe(1)
    unmount()
  })
})
