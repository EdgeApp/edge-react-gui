import { afterEach, beforeEach, expect, it, jest } from '@jest/globals'
import type { EdgeCurrencyWallet } from 'edge-core-js'

import type {
  FiatPluginUi,
  FiatPluginUtils
} from '../../../../plugins/gui/fiatPluginTypes'
import { RETURN_URL_PAYMENT } from '../../../../plugins/gui/providers/common'
import { moonpayProvider } from '../../../../plugins/gui/providers/moonpayProvider'
import type { FiatPluginOpenWebViewParams } from '../../../../plugins/gui/scenes/FiatPluginWebView'
import { moonpayRampPlugin } from '../../../../plugins/ramps/moonpay/moonpayRampPlugin'
import type { RampPluginConfig } from '../../../../plugins/ramps/rampPluginTypes'
import { makeFakeCurrencyConfig } from '../../../../util/fake/fakeCurrencyConfig'
import { ethCurrencyInfo } from '../../../../util/fake/fakeEthInfo'
import { flushPromises } from '../../../../util/fake/flushPromises'

const mockShowError = jest.fn()
jest.mock('../../../../components/services/AirshipInstance', () => ({
  showError: (error: unknown) => {
    mockShowError(error)
  },
  showToast: jest.fn()
}))
jest.mock('../../../../components/services/PermissionsManager', () => ({
  requestPermissionOnSettings: async () => false
}))
jest.mock('../../../../components/modals/ButtonsModal', () => ({
  showButtonsModal: async () => 'ok'
}))
jest.mock('../../../../plugins/gui/providers/moonpaySign', () => ({
  signMoonpayUrl: async (url: string) => url
}))

const USDC_TOKEN_ID = 'a0b86991c6218b36c1d19d4a2e9eb0ce3606eb48'
const PAYMENT_LINK = `${RETURN_URL_PAYMENT}?baseCurrencyAmount=100&baseCurrencyCode=usdc&depositWalletAddress=0xdeposit&transactionId=order-id`

const limits = {
  maxAmount: 10000,
  minAmount: 20,
  maxBuyAmount: 10000,
  minBuyAmount: 20
}
const currencies = [
  {
    ...limits,
    type: 'crypto',
    code: 'usdc',
    name: 'USD Coin',
    metadata: {
      contractAddress: `0x${USDC_TOKEN_ID}`,
      networkCode: 'ethereum'
    },
    isSellSupported: true,
    isSuspended: false,
    isSupportedInUS: true
  },
  {
    ...limits,
    type: 'fiat',
    code: 'usd',
    name: 'US Dollar',
    isSellSupported: true
  }
]
const countries = [
  { alpha2: 'US', isAllowed: true, isBuyAllowed: true, isSellAllowed: true }
]
const quoteReply = {
  baseCurrencyAmount: 100,
  baseCurrencyCode: 'usdc',
  quoteCurrencyAmount: 99
}

const token = {
  currencyCode: 'USDC',
  denominations: [{ name: 'USDC', multiplier: '1000000' }],
  displayName: 'USD Coin',
  networkLocation: { contractAddress: `0x${USDC_TOKEN_ID}` }
}
const currencyConfig = {
  ...makeFakeCurrencyConfig(ethCurrencyInfo, { [USDC_TOKEN_ID]: token }),
  builtinTokens: { [USDC_TOKEN_ID]: token }
}

const saveTxAction = jest.fn(async () => {
  throw new Error('disk full')
})
const wallet = {
  id: 'wallet-id',
  currencyInfo: ethCurrencyInfo,
  currencyConfig,
  getAddresses: async () => [
    { addressType: 'publicAddress', publicAddress: '0xsender' }
  ],
  saveTxAction
} as unknown as EdgeCurrencyWallet

const store = {
  deleteItem: async () => {},
  listItemIds: async () => [],
  getItem: async () => '',
  setItem: async () => {}
}

const request = {
  wallet,
  tokenId: USDC_TOKEN_ID,
  displayCurrencyCode: 'USDC',
  fiatCurrencyCode: 'iso:USD',
  amountType: 'crypto' as const,
  direction: 'sell' as const,
  regionCode: { countryCode: 'US' }
}

const originalFetch = global.fetch
beforeEach(() => {
  mockShowError.mockClear()
  saveTxAction.mockClear()
  global.fetch = (async (url: string) => {
    const { pathname } = new URL(url)
    const reply = pathname.endsWith('/currencies')
      ? currencies
      : pathname.endsWith('/countries')
      ? countries
      : quoteReply
    return { ok: true, json: async () => reply }
  }) as unknown as typeof fetch
})
afterEach(() => {
  global.fetch = originalFetch
})

interface SendParams {
  onBack: () => void
  onDone: (error: Error | null, tx: { txid: string }) => Promise<void>
}

/** Sells with the ramp plugin, finishing the send scene with `endSend`. */
const sellWithRampPlugin = async (
  endSend: (params: SendParams) => Promise<void>
): Promise<{ logged: jest.Mock; scenes: string[] }> => {
  const logged = jest.fn()
  const scenes: string[] = []
  let sendParams: SendParams | undefined
  let webViewParams: FiatPluginOpenWebViewParams | undefined
  const navigation = {
    pop: () => {},
    navigate: (
      scene: string,
      params: FiatPluginOpenWebViewParams & SendParams
    ) => {
      scenes.push(scene)
      if (scene === 'guiPluginWebView') webViewParams = params
      else sendParams = params
    }
  }
  const plugin = moonpayRampPlugin({
    initOptions: { apiKey: 'key', apiUrl: 'https://moonpay.test' },
    store,
    account: { currencyConfig: { ethereum: currencyConfig } },
    navigation,
    onLogEvent: logged
  } as unknown as RampPluginConfig)
  const [quote] = await plugin.fetchQuotes({
    ...request,
    amountQuery: { exchangeAmount: '100' }
  })
  const approved = quote.approveQuote({ coreWallet: wallet })
  await flushPromises()
  await webViewParams?.onUrlChange?.(PAYMENT_LINK)
  if (sendParams != null) await endSend(sendParams)
  await approved
  return { logged, scenes }
}

const saleEvent = {
  conversionValues: expect.objectContaining({
    fiatProviderId: 'moonpay',
    orderId: 'order-id'
  })
}

it('leaves a ramp plugin sell quietly when the user backs out', async () => {
  const { logged, scenes } = await sellWithRampPlugin(async params => {
    params.onBack()
  })
  expect(scenes).toEqual(['guiPluginWebView', 'send2'])
  expect(logged).not.toHaveBeenCalled()
  expect(mockShowError).not.toHaveBeenCalled()
})

it('counts a ramp plugin sell when only saving the details fails', async () => {
  const { logged, scenes } = await sellWithRampPlugin(async params => {
    await params.onDone(null, { txid: 'txid' })
  })
  expect(saveTxAction).toHaveBeenCalledTimes(1)
  expect(scenes).toEqual(['guiPluginWebView', 'send2'])
  expect(logged).toHaveBeenCalledTimes(1)
  expect(logged).toHaveBeenCalledWith('Sell_Success', saleEvent)
  expect(mockShowError).not.toHaveBeenCalled()
})

it('counts a legacy sell when only saving the details fails', async () => {
  const provider = await moonpayProvider.makeProvider({
    deviceId: 'device-id',
    apiKeys: 'key',
    getTokenId: () => USDC_TOKEN_ID,
    getTokenIdFromContract: () => USDC_TOKEN_ID,
    io: { makeUuid: async () => 'uuid', store }
  })
  const assetQuery = { ...request, paymentTypes: ['ach' as const] }
  await provider.getSupportedAssets(assetQuery)
  const quote = await provider.getQuote({
    ...assetQuery,
    exchangeAmount: '100',
    pluginId: 'ethereum',
    // eslint-disable-next-line @typescript-eslint/consistent-type-assertions
    pluginUtils: {} as FiatPluginUtils
  })

  const logged = jest.fn()
  const send = jest.fn(async () => ({ txid: 'txid' }))
  const showError = jest.fn(async () => {})
  const showUi = {
    openWebView: async (params: FiatPluginOpenWebViewParams) => {
      await params.onUrlChange?.(PAYMENT_LINK)
    },
    saveTxAction,
    send,
    showError,
    trackConversion: logged
  } as unknown as FiatPluginUi
  await quote.approveQuote({ showUi, coreWallet: wallet })
  await flushPromises()
  expect(send).toHaveBeenCalledTimes(1)
  expect(saveTxAction).toHaveBeenCalledTimes(1)
  expect(logged).toHaveBeenCalledTimes(1)
  expect(logged).toHaveBeenCalledWith('Sell_Success', saleEvent)
  expect(showError).not.toHaveBeenCalled()
})
