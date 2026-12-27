import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest
} from '@jest/globals'

import type { FiatPluginUi } from '../../../../plugins/gui/fiatPluginTypes'
import { kadoProvider } from '../../../../plugins/gui/providers/kadoProvider'
import type { FiatPluginOpenWebViewParams } from '../../../../plugins/gui/scenes/FiatPluginWebView'
import {
  installFakeFetch,
  makeTextResponse
} from '../../../../util/fake/fakeFetch'
import {
  fakeFiatWallet,
  getFakeFiatQuote,
  makeFakeFiatUi
} from '../../../../util/fake/fakeFiatProvider'
import { debugLog } from '../../../../util/logger'

jest.mock('../../../../util/logger', () => ({
  ...jest.requireActual<object>('../../../../util/logger'),
  debugLog: jest.fn()
}))

const ORDER_ID = 'abc123'
const usd = { amount: 1, currency: 'USD' }
const replies: Record<string, unknown> = {
  '/v1/ramp/blockchains': {
    success: true,
    data: {
      blockchains: [
        {
          origin: 'bitcoin',
          liveOnRamp: true,
          associatedAssets: [
            { symbol: 'BTC', isNative: true, rampProducts: ['buy', 'sell'] }
          ]
        }
      ]
    }
  },
  '/v2/ramp/quote': {
    success: true,
    message: 'ok',
    data: {
      quote: {
        baseAmount: { amount: 0.001, currency: 'BTC' },
        totalFee: usd,
        receive: { amount: 100, unitCount: 0 },
        minValue: { amount: 10, unit: 'USD' },
        maxValue: { amount: 1000, unit: 'USD' }
      }
    }
  }
}

const showError = jest.fn<FiatPluginUi['showError']>(async () => {})
const openExternalWebView = jest.fn<FiatPluginUi['openExternalWebView']>()
const send = jest.fn<FiatPluginUi['send']>()

const loggedText = (): string =>
  JSON.stringify(jest.mocked(debugLog).mock.calls)

describe('kadoProvider sell', () => {
  let fakeFetch: ReturnType<typeof installFakeFetch>

  beforeEach(() => {
    jest.clearAllMocks()
    fakeFetch = installFakeFetch(({ url }) => {
      const { pathname } = new URL(url)
      if (pathname === `/v2/public/orders/${ORDER_ID}`) {
        return makeTextResponse(503, 'Kado is down')
      }
      const reply = replies[pathname]
      if (reply == null) throw new Error(`Unexpected fetch ${url}`)
      return makeTextResponse(200, reply)
    })
  })

  afterEach(() => {
    fakeFetch.restore()
  })

  const openWidget = async (): Promise<FiatPluginOpenWebViewParams> => {
    const quote = await getFakeFiatQuote(
      kadoProvider,
      { apiKey: 'kado-secret' },
      { direction: 'sell', paymentTypes: ['ach'] }
    )
    const opened: FiatPluginOpenWebViewParams[] = []
    const showUi = makeFakeFiatUi({
      openExternalWebView,
      openWebView: async params => {
        opened.push(params)
      },
      send,
      showError
    })
    await quote.approveQuote({ showUi, coreWallet: fakeFiatWallet })
    return opened[0]
  }

  it('names the order when Kado refuses to return it', async () => {
    const { onUrlChange, url } = await openWidget()
    const { origin } = new URL(url)

    await onUrlChange?.(`${origin}/ramp/order/${ORDER_ID}?token=order-secret`)
    await jest.advanceTimersByTimeAsync(0)

    expect(send).not.toHaveBeenCalled()
    expect(showError).toHaveBeenCalledTimes(1)
    expect(String(showError.mock.calls[0][0])).toBe(
      `Error: Kado order ${ORDER_ID} returned 503: "Kado is down"`
    )
    expect(loggedText()).toContain(`/ramp/order/${ORDER_ID}`)
    expect(loggedText()).not.toMatch(/kado-secret|my-address|order-secret/)
  })

  it('opens the bank link without logging it, and shows a failure', async () => {
    const error = new Error('No browser')
    openExternalWebView.mockRejectedValue(error)
    const { onMessage } = await openWidget()

    onMessage?.(
      JSON.stringify({
        type: 'PLAID_NEW_ACH_LINK',
        payload: { link: 'https://plaid.test/bank-secret' }
      }),
      () => {}
    )
    await jest.advanceTimersByTimeAsync(0)

    expect(openExternalWebView).toHaveBeenCalledWith({
      url: 'https://plaid.test/bank-secret',
      redirectExternal: true
    })
    expect(showError).toHaveBeenCalledWith(error)
    expect(loggedText()).toContain('PLAID_NEW_ACH_LINK')
    expect(loggedText()).not.toContain('bank-secret')
  })
})
