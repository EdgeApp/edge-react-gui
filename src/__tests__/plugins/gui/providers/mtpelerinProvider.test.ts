import { afterEach, describe, expect, it, jest } from '@jest/globals'
import type { EdgeCurrencyWallet } from 'edge-core-js'

import type {
  FiatPluginUi,
  FiatPluginUtils
} from '../../../../plugins/gui/fiatPluginTypes'
import { mtpelerinProvider } from '../../../../plugins/gui/providers/mtpelerinProvider'
import type { FiatPluginOpenWebViewParams } from '../../../../plugins/gui/scenes/FiatPluginWebView'
import { makeFakeCurrencyConfig } from '../../../../util/fake/fakeCurrencyConfig'
import { ethCurrencyInfo } from '../../../../util/fake/fakeEthInfo'
import { flushPromises } from '../../../../util/fake/flushPromises'

const mockShowError = jest.fn()
jest.mock('../../../../components/services/AirshipInstance', () => ({
  showError: (error: unknown) => {
    mockShowError(error)
  }
}))

const USDC_TOKEN_ID = 'a0b86991c6218b36c1d19d4a2e9eb0ce3606eb48'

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
  getAddresses: async () => [
    { addressType: 'publicAddress', publicAddress: '0xsender' }
  ],
  signMessage: async () => '0x00'
} as unknown as EdgeCurrencyWallet

const sellQuery = {
  direction: 'sell' as const,
  paymentTypes: ['sepa' as const],
  regionCode: { countryCode: 'CH' }
}

/** Approves a sell and returns the widget's side of the message channel. */
const openWidget = async (
  saveTxAction: () => Promise<void> = async () => {}
): Promise<{
  injectJs: jest.Mock
  postMessage: (request: string, params?: unknown) => Promise<void>
  trackConversion: jest.Mock
}> => {
  global.fetch = (async (url: string) => ({
    ok: true,
    json: async () =>
      url.endsWith('/currencies/tokens')
        ? {
            usdc: {
              symbol: 'USDC',
              network: 'mainnet',
              address: `0x${USDC_TOKEN_ID}`
            }
          }
        : {
            fees: { networkFee: '0', fixFee: 0 },
            sourceCurrency: 'USDC',
            destCurrency: 'CHF',
            sourceNetwork: 'mainnet',
            destNetwork: 'fiat',
            sourceAmount: '100',
            destAmount: '88'
          }
  })) as unknown as typeof fetch

  const provider = await mtpelerinProvider.makeProvider({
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
  await provider.getSupportedAssets(sellQuery)
  const quote = await provider.getQuote({
    // eslint-disable-next-line @typescript-eslint/consistent-type-assertions
    pluginUtils: {} as FiatPluginUtils,
    wallet,
    pluginId: 'ethereum',
    tokenId: USDC_TOKEN_ID,
    displayCurrencyCode: 'USDC',
    exchangeAmount: '100',
    fiatCurrencyCode: 'iso:CHF',
    amountType: 'crypto',
    ...sellQuery
  })

  let onMessage: FiatPluginOpenWebViewParams['onMessage']
  const trackConversion = jest.fn()
  const showUi = {
    openWebView: async (params: FiatPluginOpenWebViewParams) => {
      onMessage = params.onMessage
    },
    saveTxAction,
    send: async () => ({ txid: 'txid', signedTx: '0xsigned' }),
    trackConversion
  } as unknown as FiatPluginUi
  await quote.approveQuote({ showUi, coreWallet: wallet })

  const injectJs = jest.fn()
  return {
    injectJs,
    postMessage: async (request, params) => {
      onMessage?.(JSON.stringify({ request, params }), injectJs)
      await flushPromises()
    },
    trackConversion
  }
}

describe('Mt Pelerin sell', () => {
  const originalFetch = global.fetch
  afterEach(() => {
    global.fetch = originalFetch
    mockShowError.mockClear()
  })

  const payment = { to: '0xmtpelerin', amount: '100000000' }

  it('gives the widget the wallet address', async () => {
    const { injectJs, postMessage } = await openWidget()
    await postMessage('getAddresses')
    expect(injectJs).toHaveBeenCalledWith(
      expect.stringContaining(`'onaddresses', ["0xsender"]`)
    )
  })

  it('reports a widget request that fails', async () => {
    const logged = jest.spyOn(console, 'warn').mockImplementation(() => {})
    const { postMessage } = await openWidget()
    await postMessage('signPersonalMessage')
    expect(logged).toHaveBeenCalledWith(
      'Mt Pelerin signPersonalMessage failed:',
      new Error('signPersonalMessage not supported')
    )
    expect(mockShowError).toHaveBeenCalledWith(
      new Error('signPersonalMessage not supported')
    )
    logged.mockRestore()
  })

  it('ignores a message that is not for the wallet', async () => {
    mockShowError.mockClear()
    const { injectJs, postMessage } = await openWidget()
    await postMessage('resize')
    expect(injectJs).not.toHaveBeenCalled()
    expect(mockShowError).not.toHaveBeenCalled()
  })

  it('logs the sale without the placeholder order id', async () => {
    const { postMessage, trackConversion } = await openWidget()
    await postMessage('sendTransaction', payment)
    expect(trackConversion).toHaveBeenCalledTimes(1)
    const [event, { conversionValues }] = trackConversion.mock.calls[0] as [
      string,
      { conversionValues: object }
    ]
    expect(event).toBe('Sell_Success')
    expect(conversionValues).toMatchObject({ fiatProviderId: 'mtpelerin' })
    expect(conversionValues).not.toHaveProperty('orderId')
  })

  it('tells the widget about the payment when saving details fails', async () => {
    const { injectJs, postMessage } = await openWidget(async () => {
      throw new Error('disk full')
    })
    await postMessage('sendTransaction', payment)
    expect(injectJs).toHaveBeenCalledWith(
      expect.stringContaining(`'onsenttransaction', "0xsigned"`)
    )
    expect(mockShowError).not.toHaveBeenCalled()
  })
})
