import { beforeEach, describe, expect, it, jest } from '@jest/globals'
import { act, fireEvent, render } from '@testing-library/react-native'
import type {
  EdgeCurrencyWallet,
  EdgeTokenId,
  EdgeTransaction
} from 'edge-core-js'
import * as React from 'react'

import { PendingTxModal } from '../../components/modals/PendingTxModal'
import {
  showDevError,
  showError,
  showToast
} from '../../components/services/AirshipInstance'
import { lstrings } from '../../locales/strings'
import { fakeAirshipBridge } from '../../util/fake/fakeAirshipBridge'
import { FakeProviders } from '../../util/fake/FakeProviders'

jest.mock('../../components/services/AirshipInstance', () => ({
  ...jest.requireActual<object>('../../components/services/AirshipInstance'),
  showDevError: jest.fn(),
  showError: jest.fn(),
  showToast: jest.fn()
}))

jest.useRealTimers()

type History = Map<EdgeTokenId, EdgeTransaction[] | Error>

const makeTx = (
  txid: string,
  date: number,
  confirmations: EdgeTransaction['confirmations'],
  tokenId: EdgeTokenId = 'usdc'
): EdgeTransaction =>
  ({ txid, date, confirmations, tokenId } as unknown as EdgeTransaction)

const flush = async (): Promise<void> => {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, 0))
  })
}

/** Opens the modal, then swaps in the `later` history before the tap */
async function openAndTap(
  first: History,
  later: History
): Promise<{ results: unknown[]; reads: EdgeTokenId[] }> {
  let history = first
  let reads: EdgeTokenId[] = []
  const wallet = {
    id: 'walletId',
    balanceMap: new Map(),
    currencyConfig: { allTokens: { usdc: {} } },
    enabledTokenIds: ['usdc'],
    getTransactions: async (opts: { tokenId: EdgeTokenId }) => {
      reads.push(opts.tokenId)
      const reply = history.get(opts.tokenId) ?? []
      if (reply instanceof Error) throw reply
      return reply
    }
  } as unknown as EdgeCurrencyWallet
  const results: unknown[] = []
  const bridge = {
    ...fakeAirshipBridge,
    resolve: (value: unknown) => {
      results.push(value)
    }
  }

  const rendered = render(
    <FakeProviders>
      <PendingTxModal bridge={bridge} wallet={wallet} />
    </FakeProviders>
  )
  await flush()
  history = later
  reads = []
  fireEvent.press(
    rendered.getByText(lstrings.pending_transaction_modal_go_to_transaction)
  )
  await flush()
  rendered.unmount()
  return { results, reads }
}

describe('PendingTxModal', () => {
  const blocking = makeTx('blocking', 10, 'unconfirmed')
  const pending: History = new Map([['usdc', [blocking]]])

  beforeEach(() => {
    jest.mocked(showDevError).mockClear()
    jest.mocked(showError).mockClear()
    jest.mocked(showToast).mockClear()
  })

  it('opens the pending transaction after checking only its asset', async () => {
    const { results, reads } = await openAndTap(pending, pending)
    expect(results).toEqual([blocking])
    expect(reads).toEqual(['usdc'])
    expect(showToast).not.toHaveBeenCalled()
  })

  it('says so when nothing is pending any more', async () => {
    const later: History = new Map([
      ['usdc', [makeTx('blocking', 10, 'dropped')]]
    ])
    const { results } = await openAndTap(pending, later)
    expect(results).toEqual([undefined])
    expect(showToast).toHaveBeenCalledWith(
      lstrings.pending_transactions_settled
    )
  })

  it('answers the tap when nothing was pending at the start', async () => {
    const { results } = await openAndTap(new Map(), new Map())
    expect(results).toEqual([undefined])
    expect(showToast).toHaveBeenCalledWith(
      lstrings.pending_transactions_settled
    )
  })

  it('finds on the tap what it could not load at the start', async () => {
    const first: History = new Map([['usdc', new Error('No history')]])
    const { results } = await openAndTap(first, pending)
    expect(showDevError).toHaveBeenCalledTimes(1)
    expect(results).toEqual([blocking])
  })

  it('stays open with an error when it cannot tell', async () => {
    const error = new Error('No history')
    const broken: History = new Map([['usdc', error]])
    const { results } = await openAndTap(broken, broken)
    expect(results).toEqual([])
    expect(showError).toHaveBeenCalledWith(error)
    expect(showToast).not.toHaveBeenCalled()
  })

  it('opens the known transaction over a newer one when it cannot check again', async () => {
    const newer = makeTx('newer', 20, 'unconfirmed', null)
    const first: History = new Map([
      [null, [newer]],
      ['usdc', [blocking]]
    ])
    const later: History = new Map<EdgeTokenId, EdgeTransaction[] | Error>([
      [null, [newer]],
      ['usdc', new Error('No history')]
    ])
    const { results } = await openAndTap(first, later)
    expect(results).toEqual([blocking])
    expect(showDevError).toHaveBeenCalledTimes(1)
  })

  it('opens the next one when the first has settled', async () => {
    const next = makeTx('next', 20, 'unconfirmed', null)
    const first: History = new Map([
      [null, [next]],
      ['usdc', [blocking]]
    ])
    const later: History = new Map([
      [null, [next]],
      ['usdc', [makeTx('blocking', 10, 'failed')]]
    ])
    const { results } = await openAndTap(first, later)
    expect(results).toEqual([next])
  })
})
