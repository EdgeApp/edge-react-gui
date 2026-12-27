import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest
} from '@jest/globals'
import type {
  EdgeCurrencyInfo,
  EdgeCurrencyWallet,
  EdgeTokenId
} from 'edge-core-js'

import type {
  FiatPluginUi,
  FiatPluginUtils
} from '../../../../plugins/gui/fiatPluginTypes'
import { RETURN_URL_PAYMENT } from '../../../../plugins/gui/providers/common'
import { paybisProvider } from '../../../../plugins/gui/providers/paybisProvider'
import type { FiatPluginOpenWebViewParams } from '../../../../plugins/gui/scenes/FiatPluginWebView'
import { paybisRampPlugin } from '../../../../plugins/ramps/paybis/paybisRampPlugin'
import { rampDeeplinkManager } from '../../../../plugins/ramps/rampDeeplinkHandler'
import type {
  RampPluginConfig,
  RampQuoteRequest
} from '../../../../plugins/ramps/rampPluginTypes'
import { btcCurrencyInfo } from '../../../../util/fake/fakeBtcInfo'
import { makeFakeCurrencyConfig } from '../../../../util/fake/fakeCurrencyConfig'
import { ethCurrencyInfo } from '../../../../util/fake/fakeEthInfo'
import { flushPromises } from '../../../../util/fake/flushPromises'

const mockShowError = jest.fn()
jest.mock('../../../../components/services/AirshipInstance', () => ({
  showError: (error: unknown) => {
    mockShowError(error)
  },
  showToast: jest.fn(),
  showToastSpinner: async (_message: string, promise: Promise<unknown>) =>
    await promise
}))
jest.mock('../../../../components/services/PermissionsManager', () => ({
  requestPermissionOnSettings: async () => false
}))
jest.mock('../../../../components/modals/ButtonsModal', () => ({
  showButtonsModal: async () => 'ok'
}))
jest.mock('react-native-safari-view', () => ({
  dismiss: () => {},
  show: async () => {}
}))
jest.mock('../../../../util/crypto', () => ({
  sha512HashAndSign: () => 'signature'
}))

const PAYMENT_METHOD = 'method-id-credit-card'
const PAYOUT_METHOD = 'method-id-credit-card-out'
const USDC_TOKEN_ID = 'a0b86991c6218b36c1d19d4a2e9eb0ce3606eb48'
const usd = { amount: '900', currencyCode: 'USD' }

interface SellOptions {
  currencyCode: string
  currencyInfo: EdgeCurrencyInfo
  tokenId: EdgeTokenId
  /** The asset Paybis asks the user to pay with. */
  paymentAssetId?: string
  saveTxAction?: () => Promise<void>
}

const fakePaybisApi = (url: string, options: SellOptions): unknown => {
  const { currencyCode, paymentAssetId = currencyCode } = options
  const crypto = { amount: '0.01', currencyCode }
  const { pathname } = new URL(url)
  if (pathname.endsWith('/sell-crypto')) {
    const pairs = [{ fromAssetId: currencyCode, to: ['USD'] }]
    return { data: [{ name: PAYOUT_METHOD, pairs }] }
  }
  if (pathname.endsWith('/status')) return { hasTransactions: true }
  if (pathname.endsWith('/quote')) {
    return {
      id: 'quote-id',
      currencyCodeFrom: currencyCode,
      currencyCodeTo: 'USD',
      requestedAmount: crypto,
      requestedAmountType: 'from',
      payoutMethods: [
        {
          id: PAYOUT_METHOD,
          amountFrom: crypto,
          amountTo: usd,
          fees: { networkFee: usd, serviceFee: usd, totalFee: usd },
          expiration: '2030-01-01T00:00:00Z',
          expiresAt: '2030-01-01T00:00:00Z'
        }
      ]
    }
  }
  if (pathname.endsWith('/payment-details')) {
    return {
      assetId: paymentAssetId,
      blockchain: 'blockchain',
      network: 'mainnet',
      depositAddress: 'deposit-address',
      ...crypto
    }
  }
  return { requestId: 'request-id' }
}

interface SellResult {
  logged: jest.Mock
  send: jest.Mock
  showError: jest.Mock
}

const makeWallet = (options: SellOptions): EdgeCurrencyWallet => {
  const { currencyCode, currencyInfo, saveTxAction, tokenId } = options
  const denominations = [{ name: currencyCode, multiplier: '1000000' }]
  return {
    id: 'wallet-id',
    currencyInfo,
    currencyConfig: makeFakeCurrencyConfig(
      currencyInfo,
      tokenId == null
        ? {}
        : {
            [tokenId]: {
              currencyCode,
              denominations,
              displayName: currencyCode,
              networkLocation: {}
            }
          }
    ),
    getAddresses: async () => [
      { addressType: 'publicAddress', publicAddress: 'address' }
    ],
    getReceiveAddress: async () => ({ publicAddress: 'address' }),
    saveTxAction
  } as unknown as EdgeCurrencyWallet
}

const store = {
  deleteItem: async () => {},
  listItemIds: async () => [],
  getItem: async () => 'user-id',
  setItem: async () => {}
}

const makeRequest = (
  options: SellOptions
): Omit<RampQuoteRequest, 'amountQuery' | 'wallet'> & {
  direction: 'sell'
} => ({
  displayCurrencyCode: options.currencyCode,
  tokenId: options.tokenId,
  fiatCurrencyCode: 'iso:USD',
  amountType: 'crypto' as const,
  direction: 'sell' as const,
  regionCode: { countryCode: 'US', stateProvinceCode: 'CA' }
})

/** Sells with the ramp plugin, up to the end of the send. */
const sellWithRampPlugin = async (
  options: SellOptions
): Promise<SellResult> => {
  const logged = jest.fn()
  const send = jest.fn()
  let onUrlChange: FiatPluginOpenWebViewParams['onUrlChange']
  const navigation = {
    pop: () => {},
    navigate: (
      scene: string,
      params: FiatPluginOpenWebViewParams & {
        onDone: (error: Error | null, transaction: { txid: string }) => void
      }
    ) => {
      if (scene === 'guiPluginWebView') {
        onUrlChange = params.onUrlChange
        return
      }
      send()
      params.onDone(null, { txid: 'txid' })
    }
  }

  const wallet = makeWallet(options)
  const plugin = paybisRampPlugin({
    account: { currencyWallets: { 'wallet-id': wallet } },
    initOptions: { apiKey: 'key', privateKeyB64: 'dGVzdA==' },
    store,
    navigation,
    onLogEvent: logged
  } as unknown as RampPluginConfig)
  const [quote] = await plugin.fetchQuotes({
    ...makeRequest(options),
    wallet,
    amountQuery: { exchangeAmount: '0.01' }
  })
  await quote.approveQuote({ coreWallet: wallet })
  await onUrlChange?.(RETURN_URL_PAYMENT)
  await flushPromises()
  return { logged, send, showError: mockShowError }
}

/** Sells with the legacy provider, up to the end of the send. */
const sellWithLegacyProvider = async (
  options: SellOptions
): Promise<SellResult> => {
  const provider = await paybisProvider.makeProvider({
    deviceId: 'device-id',
    apiKeys: {
      apiKey: 'key',
      partnerUrl: 'https://paybis.test',
      privateKeyB64: 'dGVzdA=='
    },
    getTokenId: () => null,
    getTokenIdFromContract: () => undefined,
    io: { makeUuid: async () => 'uuid', store }
  })
  const request = {
    ...makeRequest(options),
    paymentTypes: ['credit' as const]
  }
  await provider.getSupportedAssets(request)
  const quote = await provider.getQuote({
    ...request,
    exchangeAmount: '0.01',
    pluginId: options.currencyInfo.pluginId,
    // eslint-disable-next-line @typescript-eslint/consistent-type-assertions
    pluginUtils: {} as FiatPluginUtils
  })

  const logged = jest.fn()
  const send = jest.fn(async () => ({ txid: 'txid' }))
  const showError = jest.fn(async () => {})
  let onUrlChange: FiatPluginOpenWebViewParams['onUrlChange']
  const showUi = {
    exitScene: async () => {},
    openWebView: async (params: FiatPluginOpenWebViewParams) => {
      onUrlChange = params.onUrlChange
    },
    requestPermission: async () => true,
    saveTxAction: options.saveTxAction,
    send,
    showError,
    showToastSpinner: async (_message: string, promise: Promise<unknown>) =>
      await promise,
    trackConversion: logged,
    waitForAnimationFrame: async () => {}
  } as unknown as FiatPluginUi
  await quote.approveQuote({ showUi, coreWallet: makeWallet(options) })
  await onUrlChange?.(RETURN_URL_PAYMENT)
  await flushPromises()
  return { logged, send, showError }
}

const btcSell: SellOptions = {
  currencyCode: 'BTC',
  currencyInfo: btcCurrencyInfo,
  tokenId: null
}

describe.each([
  ['ramp plugin', sellWithRampPlugin],
  ['legacy provider', sellWithLegacyProvider]
])('Paybis sell with the %s', (_name, sellWith) => {
  const originalFetch = global.fetch
  const originalRequestAnimationFrame = global.requestAnimationFrame
  beforeEach(() => {
    mockShowError.mockClear()
    // The signing step waits for a frame, and Jest's fake timers never run one:
    global.requestAnimationFrame = onFrame => {
      onFrame(0)
      return 0
    }
  })
  afterEach(() => {
    global.fetch = originalFetch
    global.requestAnimationFrame = originalRequestAnimationFrame
  })

  const sell = async (options: SellOptions): Promise<SellResult> => {
    global.fetch = (async (url: string) => ({
      ok: true,
      json: async () => fakePaybisApi(url, options)
    })) as unknown as typeof fetch
    return await sellWith(options)
  }

  it('logs Paybis as the provider, not the chain of the sold asset', async () => {
    const { logged, showError } = await sell(btcSell)
    expect(showError).not.toHaveBeenCalled()
    expect(logged).toHaveBeenCalledTimes(1)
    expect(logged).toHaveBeenCalledWith('Sell_Success', {
      conversionValues: expect.objectContaining({
        fiatProviderId: 'paybis',
        orderId: 'request-id'
      })
    })
  })

  it('shows no payment error when only saving the details fails', async () => {
    const saveTxAction = jest.fn(async () => {
      throw new Error('disk full')
    })
    const { logged, send, showError } = await sell({
      currencyCode: 'USDC',
      currencyInfo: ethCurrencyInfo,
      tokenId: USDC_TOKEN_ID,
      saveTxAction
    })
    expect(saveTxAction).toHaveBeenCalledTimes(1)
    expect(send).toHaveBeenCalledTimes(1)
    expect(logged).toHaveBeenCalledTimes(1)
    expect(showError).not.toHaveBeenCalled()
  })

  it('names an asset it does not know instead of sending', async () => {
    const { send, showError } = await sell({
      ...btcSell,
      paymentAssetId: 'NEW-COIN'
    })
    expect(showError).toHaveBeenCalledWith(
      new Error('Paybis: Unknown asset NEW-COIN')
    )
    expect(send).not.toHaveBeenCalled()
  })
})

const fakePaybisBuyApi = (url: string): unknown => {
  const crypto = { amount: '0.01', currencyCode: 'BTC' }
  const { pathname } = new URL(url)
  if (pathname.endsWith('/buy-crypto')) {
    const to = [{ currency: 'BTC', currencyCode: 'BTC' }]
    return { data: [{ name: PAYMENT_METHOD, pairs: [{ from: 'USD', to }] }] }
  }
  if (pathname.endsWith('/status')) return { hasTransactions: true }
  if (pathname.endsWith('/quote')) {
    return {
      id: 'quote-id',
      currencyCodeFrom: 'USD',
      currencyCodeTo: 'BTC',
      requestedAmount: usd,
      requestedAmountType: 'from',
      paymentMethods: [
        {
          id: PAYMENT_METHOD,
          amountFrom: usd,
          amountTo: crypto,
          fees: { networkFee: usd, serviceFee: usd, totalFee: usd },
          expiration: '2030-01-01T00:00:00Z',
          expiresAt: '2030-01-01T00:00:00Z'
        }
      ]
    }
  }
  return { requestId: 'request-id' }
}

interface BuyResult {
  logged: jest.Mock
  showError: jest.Mock
}

const buyRequest = {
  ...makeRequest(btcSell),
  amountType: 'fiat' as const,
  direction: 'buy' as const
}

/** Buys with the ramp plugin, up to the end of the return link. */
const buyWithRampPlugin = async (
  transactionStatus: string
): Promise<BuyResult> => {
  const logged = jest.fn()
  const wallet = makeWallet(btcSell)
  const plugin = paybisRampPlugin({
    account: { currencyWallets: { 'wallet-id': wallet } },
    initOptions: { apiKey: 'key', privateKeyB64: 'dGVzdA==' },
    store,
    navigation: { pop: () => {}, navigate: () => {} },
    onLogEvent: logged
  } as unknown as RampPluginConfig)
  const [quote] = await plugin.fetchQuotes({
    ...buyRequest,
    wallet,
    amountQuery: { exchangeAmount: '900' }
  })
  await quote.approveQuote({ coreWallet: wallet })
  rampDeeplinkManager.handleDeeplink({
    type: 'ramp',
    direction: 'buy',
    providerId: 'paybis',
    path: '',
    query: { transactionStatus },
    uri: 'edge://ramp/buy/paybis'
  })
  await flushPromises()
  return { logged, showError: mockShowError }
}

/** Buys with the legacy provider, up to the end of the return link. */
const buyWithLegacyProvider = async (
  transactionStatus: string
): Promise<BuyResult> => {
  const provider = await paybisProvider.makeProvider({
    deviceId: 'device-id',
    apiKeys: {
      apiKey: 'key',
      partnerUrl: 'https://paybis.test',
      privateKeyB64: 'dGVzdA=='
    },
    getTokenId: () => null,
    getTokenIdFromContract: () => undefined,
    io: { makeUuid: async () => 'uuid', store }
  })
  const request = { ...buyRequest, paymentTypes: ['credit' as const] }
  await provider.getSupportedAssets(request)
  const quote = await provider.getQuote({
    ...request,
    exchangeAmount: '900',
    pluginId: 'bitcoin',
    // eslint-disable-next-line @typescript-eslint/consistent-type-assertions
    pluginUtils: {} as FiatPluginUtils
  })

  const logged = jest.fn()
  const showError = jest.fn(async () => {})
  let deeplinkHandler: ((link: unknown) => Promise<void>) | undefined
  const showUi = {
    buttonModal: async () => {
      throw new Error('modal failed')
    },
    openExternalWebView: async (params: {
      deeplinkHandler: (link: unknown) => Promise<void>
    }) => {
      deeplinkHandler = params.deeplinkHandler
    },
    requestPermission: async () => true,
    showError,
    showToastSpinner: async (_message: string, promise: Promise<unknown>) =>
      await promise,
    trackConversion: logged,
    waitForAnimationFrame: async () => {}
  } as unknown as FiatPluginUi
  await quote.approveQuote({ showUi, coreWallet: makeWallet(btcSell) })
  // The app shows the errors of a link handler:
  await deeplinkHandler?.({
    query: { transactionStatus },
    uri: 'edge://fiatprovider/buy/paybis'
  }).catch(showError)
  await flushPromises()
  return { logged, showError }
}

describe.each([
  ['ramp plugin', buyWithRampPlugin],
  ['legacy provider', buyWithLegacyProvider]
])('Paybis buy with the %s', (_name, buyWith) => {
  const originalFetch = global.fetch
  const originalRequestAnimationFrame = global.requestAnimationFrame
  beforeEach(() => {
    mockShowError.mockClear()
    global.requestAnimationFrame = onFrame => {
      onFrame(0)
      return 0
    }
    global.fetch = (async (url: string) => ({
      ok: true,
      json: async () => fakePaybisBuyApi(url)
    })) as unknown as typeof fetch
  })
  afterEach(() => {
    global.fetch = originalFetch
    global.requestAnimationFrame = originalRequestAnimationFrame
  })

  it('logs a buy with its order id', async () => {
    const { logged } = await buyWith('success')
    expect(logged).toHaveBeenCalledTimes(1)
    expect(logged).toHaveBeenCalledWith('Buy_Success', {
      conversionValues: expect.objectContaining({
        fiatProviderId: 'paybis',
        orderId: 'request-id'
      })
    })
  })

  it('shows an unknown status and logs nothing', async () => {
    const { logged, showError } = await buyWith('other')
    expect(logged).not.toHaveBeenCalled()
    expect(showError).toHaveBeenCalledWith(
      new Error('Paybis: Invalid transactionStatus "other".')
    )
  })
})

it('shows an error from the end of a legacy Paybis buy', async () => {
  const originalFetch = global.fetch
  global.fetch = (async (url: string) => ({
    ok: true,
    json: async () => fakePaybisBuyApi(url)
  })) as unknown as typeof fetch
  const { showError } = await buyWithLegacyProvider('success')
  expect(showError).toHaveBeenCalledWith(new Error('modal failed'))
  global.fetch = originalFetch
})
