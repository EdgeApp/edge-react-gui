import { afterEach, describe, expect, it, jest } from '@jest/globals'
import type { EdgeCurrencyWallet } from 'edge-core-js'

import type {
  FiatPluginUi,
  FiatPluginUtils
} from '../../../../plugins/gui/fiatPluginTypes'
import { kadoProvider } from '../../../../plugins/gui/providers/kadoProvider'
import type { FiatPluginOpenWebViewParams } from '../../../../plugins/gui/scenes/FiatPluginWebView'
import { makeFakeCurrencyConfig } from '../../../../util/fake/fakeCurrencyConfig'
import { ethCurrencyInfo } from '../../../../util/fake/fakeEthInfo'
import { flushPromises } from '../../../../util/fake/flushPromises'

const ORDER_ID = 'abc123'
const USDC_TOKEN_ID = 'a0b86991c6218b36c1d19d4a2e9eb0ce3606eb48'

const usdc = {
  symbol: 'USDC',
  address: `0x${USDC_TOKEN_ID}`,
  isNative: false
}
const usd = { amount: 1, currency: 'USD' }

const blockchains = {
  success: true,
  data: {
    blockchains: [
      {
        origin: 'ethereum',
        liveOnRamp: true,
        associatedAssets: [{ ...usdc, rampProducts: ['sell'] }]
      }
    ]
  }
}
const quoteReply = {
  success: true,
  message: '',
  data: {
    quote: {
      baseAmount: { amount: 100, currency: 'USDC' },
      totalFee: usd,
      receive: { amount: 99, unitCount: 99 },
      minValue: { amount: 10, unit: 'USD' },
      maxValue: { amount: 1000, unit: 'USD' }
    }
  }
}
const order = {
  success: true,
  message: '',
  data: {
    depositAddress: '0xdeposit',
    blockchain: 'ethereum',
    cryptoCurrency: usdc,
    payAmount: { amount: 100, unit: 'USDC' },
    providerDisbursementStatus: 'pending'
  }
}

const wallet = {
  id: 'wallet-id',
  currencyInfo: ethCurrencyInfo,
  currencyConfig: makeFakeCurrencyConfig(ethCurrencyInfo, {
    [USDC_TOKEN_ID]: {
      currencyCode: 'USDC',
      denominations: [{ name: 'USDC', multiplier: '1000000' }],
      displayName: 'USD Coin',
      networkLocation: {}
    }
  }),
  getReceiveAddress: async () => ({ publicAddress: '0xsender' })
} as unknown as EdgeCurrencyWallet

const request = {
  direction: 'sell' as const,
  paymentTypes: ['ach' as const],
  regionCode: { countryCode: 'US', stateProvinceCode: 'CA' }
}

interface SellOptions {
  /** A failed reply to the order lookup. */
  failedOrder?: { status: number; text: string }
  /** How many times the order page reports its address. */
  pageLoads?: number
  saveTxAction?: () => Promise<void>
}

/** Approves a sell and opens the page of the new Kado order. */
const sell = async (
  options: SellOptions
): Promise<{
  logged: jest.Mock
  send: jest.Mock
  showError: jest.Mock
}> => {
  const { failedOrder, pageLoads = 1, saveTxAction } = options
  global.fetch = (async (url: string) => {
    if (url.includes('/ramp/blockchains')) {
      return { ok: true, json: async () => blockchains }
    }
    if (url.includes('/ramp/quote')) {
      return { ok: true, json: async () => quoteReply }
    }
    if (failedOrder != null) {
      const { status, text } = failedOrder
      return { ok: false, status, text: async () => text }
    }
    return { ok: true, json: async () => order }
  }) as unknown as typeof fetch

  const provider = await kadoProvider.makeProvider({
    deviceId: 'device-id',
    apiKeys: { apiKey: 'key' },
    getTokenId: () => null,
    getTokenIdFromContract: () => undefined,
    io: {
      makeUuid: async () => 'uuid',
      store: {
        deleteItem: async () => {},
        listItemIds: async () => [],
        getItem: async () => '',
        setItem: async () => {}
      }
    }
  })
  await provider.getSupportedAssets(request)
  const quote = await provider.getQuote({
    ...request,
    amountType: 'crypto',
    displayCurrencyCode: 'USDC',
    exchangeAmount: '100',
    fiatCurrencyCode: 'iso:USD',
    pluginId: 'ethereum',
    // eslint-disable-next-line @typescript-eslint/consistent-type-assertions
    pluginUtils: {} as FiatPluginUtils,
    tokenId: USDC_TOKEN_ID
  })

  const logged = jest.fn()
  const send = jest.fn(async () => ({ txid: 'txid' }))
  const showError = jest.fn(async () => {})
  const showUi = {
    openWebView: async (params: FiatPluginOpenWebViewParams) => {
      for (let i = 0; i < pageLoads; ++i) {
        await params.onUrlChange?.(
          `https://app.kado.money/ramp/order/${ORDER_ID}`
        )
        await flushPromises()
      }
    },
    saveTxAction,
    send,
    showError,
    trackConversion: logged
  } as unknown as FiatPluginUi
  await quote.approveQuote({ showUi, coreWallet: wallet })
  await flushPromises()
  return { logged, send, showError }
}

describe('Kado sell', () => {
  const originalFetch = global.fetch
  afterEach(() => {
    global.fetch = originalFetch
  })

  it('shows why the order could not be read, and sends nothing', async () => {
    const { logged, send, showError } = await sell({
      failedOrder: { status: 503, text: 'busy' }
    })
    expect(showError).toHaveBeenCalledTimes(1)
    expect(showError).toHaveBeenCalledWith(
      new Error(`Kado: Unable to fetch order ${ORDER_ID}: 503 busy`)
    )
    expect(send).not.toHaveBeenCalled()
    expect(logged).not.toHaveBeenCalled()
  })

  it('opens one payment when the order page loads again', async () => {
    const { logged, send, showError } = await sell({ pageLoads: 2 })
    expect(send).toHaveBeenCalledTimes(1)
    expect(logged).toHaveBeenCalledTimes(1)
    expect(showError).not.toHaveBeenCalled()
  })

  it('counts a sent sell when only saving the details fails', async () => {
    const saveTxAction = jest.fn(async () => {
      throw new Error('disk full')
    })
    const { logged, send, showError } = await sell({ saveTxAction })
    expect(send).toHaveBeenCalledTimes(1)
    expect(saveTxAction).toHaveBeenCalledTimes(1)
    expect(showError).not.toHaveBeenCalled()
    expect(logged).toHaveBeenCalledTimes(1)
    expect(logged).toHaveBeenCalledWith('Sell_Success', {
      conversionValues: expect.objectContaining({
        fiatProviderId: 'kado',
        orderId: ORDER_ID
      })
    })
  })
})
