import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest
} from '@jest/globals'
import type { EdgeCurrencyWallet } from 'edge-core-js'

import { showButtonsModal } from '../../../components/modals/ButtonsModal'
import {
  showError,
  showToast
} from '../../../components/services/AirshipInstance'
import { lstrings } from '../../../locales/strings'
import { RETURN_URL_PAYMENT } from '../../../plugins/gui/providers/common'
import type { FiatPluginOpenWebViewParams } from '../../../plugins/gui/scenes/FiatPluginWebView'
import { moonpayRampPlugin } from '../../../plugins/ramps/moonpay/moonpayRampPlugin'
import type { RampLink } from '../../../plugins/ramps/rampDeeplinkHandler'
import type {
  RampPluginConfig,
  RampQuote,
  RampQuoteRequest
} from '../../../plugins/ramps/rampPluginTypes'
import { openExternalWebView } from '../../../plugins/ramps/utils/webViewUtils'
import {
  type FakeFetchCall,
  installFakeFetch,
  makeTextResponse
} from '../../../util/fake/fakeFetch'
import { debugLog } from '../../../util/logger'
import type { OnLogEvent } from '../../../util/tracking'

jest.mock('../../../util/logger', () => ({
  ...jest.requireActual<object>('../../../util/logger'),
  debugLog: jest.fn()
}))

jest.mock('../../../components/services/AirshipInstance', () => ({
  ...jest.requireActual<object>('../../../components/services/AirshipInstance'),
  showError: jest.fn(),
  showToast: jest.fn()
}))
jest.mock('../../../components/services/PermissionsManager', () => ({
  ...jest.requireActual<object>(
    '../../../components/services/PermissionsManager'
  ),
  requestPermissionOnSettings: async () => false
}))
jest.mock('../../../components/modals/ButtonsModal', () => ({
  showButtonsModal: jest.fn(async () => 'ok')
}))
jest.mock('../../../plugins/gui/providers/moonpaySign', () => ({
  signMoonpayUrl: async (url: string) => url
}))
jest.mock('../../../plugins/ramps/utils/webViewUtils', () => ({
  openExternalWebView: jest.fn(async () => 'test-deeplink-token')
}))

const API_URL = 'https://moonpay.test'
const TRANSACTION_ID = 'tx1'

// The quote the plugin shows: 100 USD in, 0.001 BTC out.
const QUOTE_FIAT_TOTAL = 100
const QUOTE_FIAT_BASE = 95
const QUOTE_CRYPTO = 0.001

const currencies = [
  {
    type: 'crypto',
    code: 'btc',
    name: 'Bitcoin',
    maxAmount: null,
    minAmount: null,
    maxBuyAmount: 2,
    minBuyAmount: 0.0001,
    maxSellAmount: 2,
    minSellAmount: 0.0001,
    metadata: { contractAddress: null, networkCode: 'bitcoin' },
    isSellSupported: true,
    isSuspended: false,
    isSupportedInUS: true
  },
  {
    type: 'fiat',
    code: 'usd',
    name: 'US Dollar',
    maxAmount: null,
    minAmount: null,
    maxBuyAmount: 10000,
    minBuyAmount: 20,
    maxSellAmount: 10000,
    minSellAmount: 20
  }
]

const countries = [
  { alpha2: 'US', isAllowed: true, isBuyAllowed: true, isSellAllowed: true }
]

const buyQuote = {
  baseCurrencyCode: 'usd',
  baseCurrencyAmount: QUOTE_FIAT_BASE,
  quoteCurrencyAmount: QUOTE_CRYPTO,
  quoteCurrencyCode: 'btc',
  totalAmount: QUOTE_FIAT_TOTAL
}

const sellQuote = {
  baseCurrencyCode: 'btc',
  baseCurrencyAmount: QUOTE_CRYPTO,
  quoteCurrencyAmount: QUOTE_FIAT_TOTAL
}

// GET /v1/transactions/:id right after the widget redirect: MoonPay has not
// settled the crypto amount or the fees yet.
const pendingTransaction = {
  id: TRANSACTION_ID,
  status: 'pending',
  baseCurrencyAmount: QUOTE_FIAT_BASE,
  quoteCurrencyAmount: null,
  feeAmount: null,
  extraFeeAmount: null,
  networkFeeAmount: null
}

// A settled order whose fees add up to the quoted total, 95 + 3 + 1.5 + 0.5:
const completedTransaction = {
  id: TRANSACTION_ID,
  status: 'completed',
  baseCurrencyAmount: QUOTE_FIAT_BASE,
  quoteCurrencyAmount: QUOTE_CRYPTO,
  feeAmount: 3,
  extraFeeAmount: 0.5,
  networkFeeAmount: 1.5
}

const transactionPath = `/v1/transactions/${TRANSACTION_ID}`

let transactionReply: Response
let fakeFetch: ReturnType<typeof installFakeFetch>

/** Answers the plugin's requests as the MoonPay API would. */
const fakeMoonpayApi = (call: FakeFetchCall): Response => {
  const { pathname } = new URL(call.url)
  switch (pathname) {
    case '/v3/currencies':
      return makeTextResponse(200, currencies)
    case '/v3/countries':
      return makeTextResponse(200, countries)
    case '/v3/currencies/btc/buy_quote/':
      return makeTextResponse(200, buyQuote)
    case '/v3/currencies/btc/sell_quote/':
      return makeTextResponse(200, sellQuote)
    case transactionPath:
      return transactionReply
  }
  throw new Error(`Unexpected fetch ${call.url}`)
}

const bitcoinCurrencyConfig = {
  allTokens: {},
  currencyInfo: {
    pluginId: 'bitcoin',
    currencyCode: 'BTC',
    denominations: [{ name: 'BTC', multiplier: '100000000' }]
  }
}

/** The Bitcoin wallet the quote is requested and approved for. */
const coreWallet = {
  id: 'wallet-id',
  currencyInfo: bitcoinCurrencyConfig.currencyInfo,
  currencyConfig: bitcoinCurrencyConfig,
  getAddresses: async () => [
    { addressType: 'segwitAddress', publicAddress: 'bc1qtestaddress' }
  ]
} as unknown as EdgeCurrencyWallet

const request: RampQuoteRequest = {
  wallet: coreWallet,
  tokenId: null,
  displayCurrencyCode: 'BTC',
  fiatCurrencyCode: 'iso:USD',
  amountType: 'fiat',
  amountQuery: { exchangeAmount: String(QUOTE_FIAT_TOTAL) },
  direction: 'buy',
  regionCode: { countryCode: 'US' }
}

const onLogEvent = jest.fn<OnLogEvent>()

const makeConfig = (
  // eslint-disable-next-line @typescript-eslint/consistent-type-assertions
  navigation = {} as RampPluginConfig['navigation']
): RampPluginConfig => ({
  initOptions: { apiKey: 'test-api-key', apiUrl: API_URL },
  store: {
    deleteItem: async () => {},
    listItemIds: async () => [],
    getItem: async () => '',
    setItem: async () => {}
  },
  account: {
    currencyConfig: { bitcoin: bitcoinCurrencyConfig }
  } as unknown as RampPluginConfig['account'],
  navigation,
  onLogEvent,
  // eslint-disable-next-line @typescript-eslint/consistent-type-assertions
  disklet: {} as RampPluginConfig['disklet']
})

/**
 * Quotes a 100 USD credit card buy, approves it, and returns the deep link
 * handler the plugin registered with the external web view.
 */
const approveCreditBuy = async (): Promise<
  (link: RampLink) => void | Promise<void>
> => {
  const quotes = await moonpayRampPlugin(makeConfig()).fetchQuotes(request)
  const quote: RampQuote | undefined = quotes.find(
    candidate => candidate.paymentType === 'credit'
  )
  if (quote == null) throw new Error('No credit quote')
  expect(quote.fiatAmount).toBe(String(QUOTE_FIAT_TOTAL))
  expect(quote.cryptoAmount).toBe(String(QUOTE_CRYPTO))

  await quote.approveQuote({ coreWallet })

  const { calls } = jest.mocked(openExternalWebView).mock
  const handler = calls[calls.length - 1]?.[0].deeplink?.handler
  if (handler == null) throw new Error('No deep link handler registered')
  return handler
}

/** The deep link MoonPay's widget redirects to once the order is placed. */
const successLink: RampLink = {
  type: 'ramp',
  direction: 'buy',
  providerId: 'moonpay',
  path: '',
  query: { transactionId: TRANSACTION_ID, transactionStatus: 'pending' },
  uri: `edge://ramp/buy/moonpay?transactionId=${TRANSACTION_ID}&transactionStatus=pending`
}

const loggedEvents = (): string[] =>
  onLogEvent.mock.calls.map(([eventName]) => eventName)

describe('moonpayRampPlugin buy deep link', () => {
  beforeEach(() => {
    onLogEvent.mockClear()
    jest.mocked(openExternalWebView).mockClear()
    jest.mocked(showButtonsModal).mockClear()
    jest.mocked(showToast).mockClear()
    fakeFetch = installFakeFetch(fakeMoonpayApi)
  })

  afterEach(() => {
    fakeFetch.restore()
  })

  it('logs Buy_Success without a mismatch for a pending order', async () => {
    transactionReply = makeTextResponse(200, pendingTransaction)
    const handler = await approveCreditBuy()

    await handler(successLink)

    const requests = fakeFetch.calls.map(call => call.url)
    expect(requests.filter(url => url.includes(transactionPath))).toEqual([
      `${API_URL}${transactionPath}?apiKey=test-api-key`
    ])
    expect(loggedEvents()).toEqual(['Buy_Success'])
    // Nothing settled yet, so the quoted amounts are what gets reported:
    expect(onLogEvent.mock.calls[0][1]).toMatchObject({
      conversionValues: {
        conversionType: 'buy',
        sourceFiatCurrencyCode: 'iso:USD',
        sourceFiatAmount: String(QUOTE_FIAT_TOTAL),
        fiatProviderId: 'moonpay',
        orderId: TRANSACTION_ID
      },
      _apiFiatAmount: undefined,
      _apiCryptoAmount: undefined
    })
    expect(showButtonsModal).toHaveBeenCalledTimes(1)
  })

  it('logs Buy_Success without a mismatch when a completed order matches the quote', async () => {
    transactionReply = makeTextResponse(200, completedTransaction)
    const handler = await approveCreditBuy()

    await handler(successLink)

    expect(loggedEvents()).toEqual(['Buy_Success'])
    expect(onLogEvent.mock.calls[0][1]).toMatchObject({
      conversionValues: { sourceFiatAmount: String(QUOTE_FIAT_TOTAL) },
      _apiFiatAmount: String(QUOTE_FIAT_TOTAL),
      _apiCryptoAmount: String(QUOTE_CRYPTO)
    })
  })

  it('logs Buy_Tracking_Mismatch when the completed crypto amount differs from the quote', async () => {
    const settledCrypto = 0.0009
    transactionReply = makeTextResponse(200, {
      ...completedTransaction,
      quoteCurrencyAmount: settledCrypto
    })
    const handler = await approveCreditBuy()

    await handler(successLink)

    expect(loggedEvents()).toEqual(['Buy_Success', 'Buy_Tracking_Mismatch'])
    expect(onLogEvent.mock.calls[1][1]).toMatchObject({
      error: 'Closure values differ from API values',
      _closureCryptoAmount: String(QUOTE_CRYPTO),
      _apiCryptoAmount: String(settledCrypto)
    })
  })

  it('logs only Buy_Tracking_Mismatch when the transaction query fails', async () => {
    transactionReply = makeTextResponse(500, { message: 'Internal error' })
    const handler = await approveCreditBuy()

    await handler(successLink)

    expect(loggedEvents()).toEqual(['Buy_Tracking_Mismatch'])
    expect(onLogEvent.mock.calls[0][1]).toMatchObject({
      error:
        'API query failed: Moonpay tx query for tx1 returned 500: {"message":"Internal error"}',
      conversionValues: {
        sourceFiatAmount: String(QUOTE_FIAT_TOTAL),
        orderId: TRANSACTION_ID
      }
    })
    // The user still sees the purchase confirmation:
    expect(showButtonsModal).toHaveBeenCalledTimes(1)
  })

  it('cuts a long error reply short, so the event stays within its size limit', async () => {
    transactionReply = makeTextResponse(502, 'x'.repeat(5000))
    const handler = await approveCreditBuy()

    await handler(successLink)

    const [, values] = onLogEvent.mock.calls[0]
    expect(String(values?.error).length).toBeLessThan(300)
  })

  it('logs only Buy_Tracking_Mismatch for a failed order', async () => {
    transactionReply = makeTextResponse(200, {
      ...pendingTransaction,
      status: 'failed'
    })
    const handler = await approveCreditBuy()

    await handler(successLink)

    expect(loggedEvents()).toEqual(['Buy_Tracking_Mismatch'])
    expect(onLogEvent.mock.calls[0][1]).toMatchObject({
      error: 'Moonpay order failed'
    })
    // The user is told the order failed, never that it completed:
    expect(showButtonsModal).not.toHaveBeenCalled()
    expect(showToast).toHaveBeenCalledWith(
      lstrings.fiat_plugin_buy_failed_try_again,
      expect.any(Number)
    )
  })

  it('names the order and status in the log when the redirect is not pending', async () => {
    const handler = await approveCreditBuy()
    jest.mocked(console.log).mockClear()

    await handler({
      ...successLink,
      query: { transactionId: TRANSACTION_ID, transactionStatus: 'failed' }
    })

    expect(console.log).toHaveBeenCalledWith(
      `Moonpay buy redirect: order ${TRANSACTION_ID}, status failed`
    )
    expect(loggedEvents()).toEqual([])
  })
})

describe('moonpayRampPlugin sell widget', () => {
  const navigate = jest.fn<(scene: string, params: unknown) => void>()

  beforeEach(() => {
    navigate.mockClear()
    jest.mocked(debugLog).mockClear()
    jest.mocked(showError).mockClear()
    fakeFetch = installFakeFetch(fakeMoonpayApi)
  })

  afterEach(() => {
    fakeFetch.restore()
  })

  /** Approves a bank sell of the quote and returns the widget it opens. */
  const openWidget = async (): Promise<FiatPluginOpenWebViewParams> => {
    const navigation = {
      navigate,
      pop: () => {}
    } as unknown as RampPluginConfig['navigation']
    const quotes = await moonpayRampPlugin(makeConfig(navigation)).fetchQuotes({
      ...request,
      direction: 'sell'
    })
    const quote = quotes.find(candidate => candidate.paymentType === 'ach')
    if (quote == null) throw new Error('No ach quote')
    // The approval stays pending until the widget closes:
    quote.approveQuote({ coreWallet }).catch((error: unknown) => {
      showError(error)
    })
    await jest.advanceTimersByTimeAsync(0)
    expect(navigate).toHaveBeenCalledTimes(1)
    const [scene, params] = navigate.mock.calls[0]
    expect(scene).toBe('guiPluginWebView')
    return params as FiatPluginOpenWebViewParams
  }

  it('opens the send scene for the order, and logs no key or address', async () => {
    const { onUrlChange, url } = await openWidget()
    expect(url).toContain('test-api-key')
    expect(url).toContain('bc1qtestaddress')

    onUrlChange?.(
      `${RETURN_URL_PAYMENT}moonpay/bitcoin/?baseCurrencyAmount=0.001&baseCurrencyCode=btc&depositWalletAddress=bc1deposit&transactionId=${TRANSACTION_ID}`
    )?.catch(showError)
    await jest.advanceTimersByTimeAsync(0)

    expect(navigate).toHaveBeenLastCalledWith(
      'send2',
      expect.objectContaining({
        spendInfo: expect.objectContaining({
          spendTargets: [
            { nativeAmount: '100000', publicAddress: 'bc1deposit' }
          ]
        })
      })
    )
    const logged = JSON.stringify(jest.mocked(debugLog).mock.calls)
    expect(logged).toContain(`transactionId=${TRANSACTION_ID}`)
    expect(logged).not.toMatch(/test-api-key|bc1qtestaddress|bc1deposit/)
    expect(showError).not.toHaveBeenCalled()
  })

  it('names the problem when the redirect lacks the order', async () => {
    const { onUrlChange } = await openWidget()

    await onUrlChange?.(RETURN_URL_PAYMENT)

    expect(navigate).toHaveBeenCalledTimes(1)
    expect(showError).toHaveBeenCalledWith(
      new Error('Moonpay missing parameters')
    )
  })
})
