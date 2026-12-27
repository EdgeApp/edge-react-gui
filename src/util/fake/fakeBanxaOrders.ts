import type { EdgeFetchFunction, EdgeTransaction } from 'edge-core-js'

import type { fetchInfo } from '../network'
import { makeTextResponse } from './fakeFetch'

type FetchReply = Awaited<ReturnType<EdgeFetchFunction>>

/** An info server reply, typed for a `fetchInfo` or `fetchInfoOnce` mock. */
export const makeInfoReply = (status: number, body: unknown): FetchReply =>
  makeTextResponse(status, body) as unknown as FetchReply

/**
 * Answers `fetchInfo` as an info server that has `order`: signatures for the
 * older Banxa API, plus lookups and confirmations of the order.
 */
export const makeFakeInfoServer =
  (order?: object) =>
  async (path: string): Promise<FetchReply> => {
    if (path.startsWith('v1/createHmac/')) {
      return makeInfoReply(200, { signature: 'test-signature' })
    }
    return makeInfoReply(
      200,
      path.endsWith('/confirm') ? { success: true } : order
    )
  }

/** The confirmations among a `fetchInfo` mock's calls. */
export const getConfirmations = (
  calls: Array<Parameters<typeof fetchInfo>>
): unknown[] =>
  calls
    .filter(
      ([path]) => path === 'v1/banxa/test-hmac-user/orders/order-1/confirm'
    )
    .map(([, options]) => JSON.parse(options?.body as string))

/** A sell order that Banxa waits to be paid for. */
export const PAYABLE_ORDER = {
  id: 'order-1',
  status: 'waitingPayment',
  cryptoAmount: '0.0015',
  walletAddress: 'deposit-address',
  walletAddressTag: 'deposit-tag'
}

/** Logged when a checkout falls back to Banxa's older API. */
export const UNBOUND_WARNING =
  'Banxa orders are not bound: the info server has no route'

/** An order as Banxa's older API reports it. */
export const makeLegacyOrder = (status: string, rest: object = {}): Response =>
  makeTextResponse(200, {
    data: {
      order: {
        id: 'legacy-1',
        coin_amount: 0.0015,
        status,
        wallet_address: 'legacy-deposit',
        ...rest
      }
    }
  })

export const fakeBitcoinConfig = {
  allTokens: {},
  currencyInfo: {
    pluginId: 'bitcoin',
    currencyCode: 'BTC',
    denominations: [{ name: 'BTC', multiplier: '100000000' }],
    memoOptions: []
  }
}

export const FAKE_TX = { txid: 'txid-1' } as unknown as EdgeTransaction
