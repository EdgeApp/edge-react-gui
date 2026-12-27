import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest
} from '@jest/globals'
import { floor, gt, mul } from 'biggystring'
import {
  type EdgeCurrencyWallet,
  type EdgeTransaction,
  PendingFundsError
} from 'edge-core-js'
import SafariView from 'react-native-safari-view'

import type { SendScene2Params } from '../../../components/scenes/SendScene2'
import {
  showError,
  showToast
} from '../../../components/services/AirshipInstance'
import { lstrings } from '../../../locales/strings'
import type { FiatPaymentType } from '../../../plugins/gui/fiatPluginTypes'
import { FiatProviderError } from '../../../plugins/gui/fiatProviderTypes'
import { RETURN_URL_PAYMENT } from '../../../plugins/gui/providers/common'
import type { FiatPluginOpenWebViewParams } from '../../../plugins/gui/scenes/FiatPluginWebView'
import { paybisRampPlugin } from '../../../plugins/ramps/paybis/paybisRampPlugin'
import { rampDeeplinkManager } from '../../../plugins/ramps/rampDeeplinkHandler'
import type {
  RampCheckSupportRequest,
  RampPlugin,
  RampPluginConfig,
  RampQuote,
  RampQuoteRequest,
  SettlementRange
} from '../../../plugins/ramps/rampPluginTypes'
import { getSettlementRange } from '../../../plugins/ramps/utils/getSettlementRange'
import {
  type FakeFetchCall,
  installFakeFetch,
  makeTextResponse
} from '../../../util/fake/fakeFetch'
import {
  type FakePaybisBuyMethod,
  fakePaybisDisplayNameBuyMethods,
  fakePaybisLiveBuyMethods
} from '../../../util/fake/fakePaybisBuyPairs'
import {
  fakePaybisLiveSellMethods,
  type FakePaybisSellMethod
} from '../../../util/fake/fakePaybisSellPairs'

jest.mock('../../../components/services/AirshipInstance', () => ({
  ...jest.requireActual<object>('../../../components/services/AirshipInstance'),
  showError: jest.fn(),
  showToast: jest.fn(),
  showToastSpinner: async (message: string, promise: Promise<unknown>) =>
    await promise
}))
jest.mock('../../../components/services/PermissionsManager', () => ({
  ...jest.requireActual<object>(
    '../../../components/services/PermissionsManager'
  ),
  requestPermissionOnSettings: async () => false
}))
jest.mock('../../../util/crypto', () => ({
  ...jest.requireActual<object>('../../../util/crypto'),
  sha512HashAndSign: () => 'test-signature'
}))

interface QuoteBody {
  currencyCodeFrom: string
  currencyCodeTo: string
  amount: string
  directionChange: 'from' | 'to'
  paymentMethod?: string
  payoutMethod?: string
}

interface OrderBody {
  paymentMethod?: string
  payoutMethod?: string
}

interface FakeLimit {
  /** Ceiling Paybis reports in its over-limit error. */
  reported: string
  currencyCode: string
  /** Largest amount actually accepted; defaults to the reported ceiling. */
  accepted?: string
}

const CREDIT_BUY = 'method-id-credit-card'
const CREDIT_SELL = 'method-id-mass-pay-credit-card-out'
const REVOLUT_BUY = 'method-id_bridgerpay_revolutpay'
const APPLE_PAY_BUY = 'method-id-apple-pay-credit-card'
const GOOGLE_PAY_BUY = 'method-id-google-pay-credit-card'
const NETELLER_BUY = 'method-id_bridgerpay_neteller'
const PAYPAL_BUY = 'method-id_bridgerpay_paypal'
const SEPA_BUY = 'method-id-manual-bank-transfer'
const SKRILL_BUY = 'method-id_apm_bridgerpay_skrill'
const SWIFT_BUY = 'method-id-swift-bank-transfer'
const NETELLER_SELL = 'method-id_bridgerpay_sell_neteller'
const SEPA_SELL = 'method-id-bank-transfer-out'
const SKRILL_SELL = 'method-id_bridgerpay_sell_skrill'
const SWIFT_SELL = 'method-id-swift-bank-transfer-out'
const DISPLAY_NAME_IDS = fakePaybisDisplayNameBuyMethods.map(
  method => method.name
)

const INSTANT_SETTLEMENT: SettlementRange = {
  min: { value: 0, unit: 'minutes' },
  max: { value: 24, unit: 'hours' }
}
const KLARNA_SETTLEMENT: SettlementRange = {
  min: { value: 5, unit: 'minutes' },
  max: { value: 24, unit: 'hours' }
}
/** Paybis's SWIFT processing time, which its SWIFT quotes show. */
const SWIFT_SETTLEMENT: SettlementRange = {
  min: { value: 2, unit: 'days' },
  max: { value: 3, unit: 'days' }
}

let fakeFetch: ReturnType<typeof installFakeFetch>
let limit: FakeLimit | undefined
/** The buy methods of the fake API's buy-pairs reply. */
let buyMethods: FakePaybisBuyMethod[] = fakePaybisLiveBuyMethods
/** The payout methods of the fake API's sell-pairs reply. */
let sellMethods: FakePaybisSellMethod[] = fakePaybisLiveSellMethods
/** Method IDs the fake API quotes; any other ID gets an error entry. */
let answeredIds: string[] = [CREDIT_BUY, CREDIT_SELL]
/** Error messages for named method IDs, in place of the default one. */
let errorMessages: Partial<Record<string, string>> = {}
/**
 * The method IDs the fake API's quote replies carry for named requested
 * IDs, in place of the requested one.
 */
let replyIds: Partial<Record<string, string>> = {}
/** The asset the fake API's payment-details reply names. */
let paymentAssetId = 'BTC'
/** The fake API's payment-details reply waits for this to settle. */
let paymentDetailsHeld: Promise<void> = Promise.resolve()
/** The fake API's quote reply for a method ID waits for this to settle. */
let quoteReplyHeld: (methodId: string) => Promise<void> = async () => {}

const quoteMethod = (body: QuoteBody): object => {
  const amount = { amount: body.amount, currencyCode: 'USD' }
  const requestedId = body.paymentMethod ?? body.payoutMethod ?? ''
  return {
    id: replyIds[requestedId] ?? requestedId,
    amountFrom: { ...amount, currencyCode: body.currencyCodeFrom },
    amountTo: { ...amount, currencyCode: body.currencyCodeTo },
    fees: { networkFee: amount, serviceFee: amount, totalFee: amount },
    expiration: '2030-01-01T00:00:00Z',
    expiresAt: '2030-01-01T00:00:00Z'
  }
}

const quoteResponse = (body: QuoteBody): object => {
  const methodId = body.paymentMethod ?? body.payoutMethod ?? ''
  const isSell = body.payoutMethod != null
  const base = {
    id: 'quote-id',
    currencyCodeFrom: body.currencyCodeFrom,
    currencyCodeTo: body.currencyCodeTo,
    requestedAmount: {
      amount: body.amount,
      currencyCode:
        body.directionChange === 'from'
          ? body.currencyCodeFrom
          : body.currencyCodeTo
    },
    requestedAmountType: body.directionChange
  }

  let message: string | undefined
  if (!answeredIds.includes(methodId)) {
    message = errorMessages[methodId] ?? 'Payment method is not available'
  } else if (
    limit != null &&
    gt(body.amount, limit.accepted ?? limit.reported)
  ) {
    message = `You can buy or sell up to ${limit.reported} ${limit.currencyCode} per order`
  }

  if (message != null) {
    const errors = [
      {
        [isSell ? 'payoutMethod' : 'paymentMethod']: methodId,
        error: { message }
      }
    ]
    return isSell
      ? { ...base, payoutMethodErrors: errors }
      : { ...base, paymentMethodErrors: errors }
  }
  return isSell
    ? { ...base, payoutMethods: [quoteMethod(body)] }
    : { ...base, paymentMethods: [quoteMethod(body)] }
}

/** Answers the plugin's requests as the Paybis API would. */
const fakePaybisApi = async (call: FakeFetchCall): Promise<Response> => {
  const { pathname } = new URL(call.url)
  if (pathname.endsWith('/currency/pairs/buy-crypto')) {
    return makeTextResponse(200, { data: buyMethods })
  }
  if (pathname.endsWith('/currency/pairs/sell-crypto')) {
    return makeTextResponse(200, { data: sellMethods })
  }
  if (pathname.endsWith('/status')) {
    return makeTextResponse(200, { hasTransactions: true })
  }
  if (pathname.endsWith('/quote')) {
    const body = call.body as QuoteBody
    await quoteReplyHeld(body.paymentMethod ?? body.payoutMethod ?? '')
    return makeTextResponse(200, quoteResponse(body))
  }
  if (pathname.endsWith('/v2/public/request')) {
    return makeTextResponse(200, {
      requestId: 'request-id',
      oneTimeToken: 'ott'
    })
  }
  if (pathname.endsWith('/payment-details')) {
    await paymentDetailsHeld
    return makeTextResponse(200, {
      assetId: paymentAssetId,
      blockchain: 'bitcoin',
      network: 'mainnet',
      depositAddress: 'deposit-address',
      currencyCode: 'BTC',
      amount: '0.001'
    })
  }
  throw new Error(`Unexpected fetch ${call.url}`)
}

/** The parsed bodies of the requests the plugin sent to a path. */
const bodiesSentTo = (path: string): unknown[] =>
  fakeFetch.calls
    .filter(call => new URL(call.url).pathname.endsWith(path))
    .map(call => call.body)

/** The plugin's quote requests. */
const quoteBodies = (): QuoteBody[] => bodiesSentTo('/quote') as QuoteBody[]

/** The number of quote requests the plugin sent under the method ID. */
const countQuotedUnder = (methodId: string): number =>
  quoteBodies().filter(
    body => (body.paymentMethod ?? body.payoutMethod) === methodId
  ).length

const makePlugin = (
  // eslint-disable-next-line @typescript-eslint/consistent-type-assertions
  navigation = {} as RampPluginConfig['navigation'],
  onLogEvent: RampPluginConfig['onLogEvent'] = () => {}
): RampPlugin => {
  const config: RampPluginConfig = {
    initOptions: {
      apiKey: 'test-api-key',
      apiUrl: 'https://paybis.test',
      privateKeyB64: 'dGVzdA=='
    },
    store: {
      deleteItem: async () => {},
      listItemIds: async () => [],
      getItem: async () => 'test-user-id',
      setItem: async () => {}
    },
    // eslint-disable-next-line @typescript-eslint/consistent-type-assertions
    account: {} as RampPluginConfig['account'],
    navigation,
    onLogEvent,
    // eslint-disable-next-line @typescript-eslint/consistent-type-assertions
    disklet: {} as RampPluginConfig['disklet']
  }
  return paybisRampPlugin(config)
}

const makeRequest = (
  overrides: Partial<RampQuoteRequest> & Pick<RampQuoteRequest, 'amountQuery'>
): RampQuoteRequest => ({
  // eslint-disable-next-line @typescript-eslint/consistent-type-assertions
  wallet: { currencyInfo: { pluginId: 'bitcoin' } } as EdgeCurrencyWallet,
  tokenId: null,
  displayCurrencyCode: 'BTC',
  fiatCurrencyCode: 'iso:USD',
  amountType: 'crypto',
  direction: 'sell',
  regionCode: { countryCode: 'US', stateProvinceCode: 'CA' },
  ...overrides
})

/** Unwraps the single FiatProviderError from the plugin's AggregateError. */
const getProviderError = async (
  promise: Promise<unknown>
): Promise<FiatProviderError> => {
  const error = await promise.then(
    () => undefined,
    (e: unknown) => e
  )
  expect(error).toBeInstanceOf(AggregateError)
  const providerErrors = (error as AggregateError).errors.filter(
    e => e instanceof FiatProviderError
  )
  expect(providerErrors).toHaveLength(1)
  return providerErrors[0]
}

/** A Bitcoin buy of a fiat amount, in the country and paid with the fiat. */
const makeBuyRequest = (
  countryCode: string,
  fiat: string,
  exchangeAmount = '200'
): RampQuoteRequest =>
  makeRequest({
    amountQuery: { exchangeAmount },
    amountType: 'fiat',
    direction: 'buy',
    fiatCurrencyCode: `iso:${fiat}`,
    regionCode: { countryCode }
  })

/** A sell of 0.01 Bitcoin, in the country and paid out in the fiat. */
const makeSellRequest = (countryCode: string, fiat: string): RampQuoteRequest =>
  makeRequest({
    amountQuery: { exchangeAmount: '0.01' },
    fiatCurrencyCode: `iso:${fiat}`,
    regionCode: { countryCode }
  })

/** A Litecoin wallet, for a request with a crypto the fakes do not list. */
const litecoinWallet = {
  currencyInfo: { pluginId: 'litecoin' }
} as unknown as EdgeCurrencyWallet

const sortStrings = (list: string[]): string[] =>
  [...list].sort((a, b) => a.localeCompare(b))

const broadcastTx = jest.fn(async (tx: EdgeTransaction) => tx)

/** The Bitcoin wallet a quote is approved for, buy or sell. */
const coreWallet = {
  id: 'wallet-id',
  currencyInfo: { pluginId: 'bitcoin' },
  currencyConfig: {
    currencyInfo: {
      pluginId: 'bitcoin',
      denominations: [{ name: 'BTC', multiplier: '100000000' }]
    }
  },
  getReceiveAddress: async () => ({ publicAddress: 'receive-address' }),
  broadcastTx
} as unknown as EdgeCurrencyWallet

/**
 * Runs the calling describe's tests on real timers, since the plugin waits
 * for an animation frame before it signs a request.
 */
const withRealTimers = (): void => {
  beforeEach(() => {
    jest.useRealTimers()
  })
  afterEach(() => {
    jest.useFakeTimers()
  })
}

/** Lets the plugin's pending fetches and navigation settle, on real timers. */
const settle = async (): Promise<void> => {
  for (let i = 0; i < 10; ++i) {
    await new Promise(resolve => setTimeout(resolve, 0))
  }
}

/**
 * Approves the quote of each payment type, in order, and returns the method
 * ID each order sent, as a buy's paymentMethod or a sell's payoutMethod.
 */
const orderMethodIds = async (
  quotes: RampQuote[],
  paymentTypes: FiatPaymentType[]
): Promise<Array<string | undefined>> => {
  for (const paymentType of paymentTypes) {
    const quote = quotes.find(
      candidate => candidate.paymentType === paymentType
    )
    if (quote == null) throw new Error(`No ${paymentType} quote`)
    await quote.approveQuote({ coreWallet })
    await quote.closeQuote()
  }
  return (bodiesSentTo('/v2/public/request') as OrderBody[]).map(
    body => body.paymentMethod ?? body.payoutMethod
  )
}

beforeEach(() => {
  limit = undefined
  buyMethods = fakePaybisLiveBuyMethods
  sellMethods = fakePaybisLiveSellMethods
  answeredIds = [CREDIT_BUY, CREDIT_SELL]
  errorMessages = {}
  replyIds = {}
  paymentAssetId = 'BTC'
  paymentDetailsHeld = Promise.resolve()
  quoteReplyHeld = async () => {}
  fakeFetch = installFakeFetch(fakePaybisApi)
})

afterEach(() => {
  fakeFetch.restore()
})

describe('paybisRampPlugin fetchQuotes over-limit handling', () => {
  it('re-quotes a sell max below a crypto ceiling', async () => {
    limit = { reported: '0.22910004', currencyCode: 'BTC' }
    const quotes = await makePlugin().fetchQuotes(
      makeRequest({ amountQuery: { maxExchangeAmount: '1.5' } })
    )

    const expected = floor(mul('0.22910004', '0.995'), -8)
    expect(quoteBodies().map(body => body.amount)).toEqual(['1.5', expected])
    expect(quotes).toHaveLength(1)
    expect(quotes[0].cryptoAmount).toBe(expected)
  })

  it('re-quotes a buy max at an exact fiat ceiling', async () => {
    limit = { reported: '5000', currencyCode: 'USD' }
    answeredIds = [CREDIT_BUY, APPLE_PAY_BUY, GOOGLE_PAY_BUY]
    const quotes = await makePlugin().fetchQuotes(
      makeRequest({
        amountQuery: { max: true },
        amountType: 'fiat',
        direction: 'buy'
      })
    )

    // The card, Apple Pay and Google Pay methods each re-quote at the ceiling:
    for (const methodId of [CREDIT_BUY, APPLE_PAY_BUY, GOOGLE_PAY_BUY]) {
      expect(
        quoteBodies()
          .filter(body => body.paymentMethod === methodId)
          .map(body => body.amount)
      ).toEqual(['10000', '5000'])
    }
    const credit = quotes.find(quote => quote.paymentType === 'credit')
    expect(credit?.fiatAmount).toBe('5000')
  })

  it('throws overLimit without retrying when the ceiling is in another currency', async () => {
    limit = { reported: '20000', currencyCode: 'USD', accepted: '1' }
    const error = await getProviderError(
      makePlugin().fetchQuotes(
        makeRequest({ amountQuery: { maxExchangeAmount: '1.5' } })
      )
    )

    expect(error.quoteError).toMatchObject({
      errorType: 'overLimit',
      errorAmount: 20000,
      displayCurrencyCode: 'USD'
    })
    expect(quoteBodies()).toHaveLength(1)
  })

  it('throws overLimit on the first attempt for a non-max request', async () => {
    limit = { reported: '0.22910004', currencyCode: 'BTC' }
    const error = await getProviderError(
      makePlugin().fetchQuotes(
        makeRequest({ amountQuery: { exchangeAmount: '1.5' } })
      )
    )

    expect(error.quoteError).toMatchObject({
      errorType: 'overLimit',
      errorAmount: 0.22910004,
      displayCurrencyCode: 'BTC'
    })
    expect(quoteBodies()).toHaveLength(1)
  })

  it('throws overLimit when the re-quote is still over the ceiling', async () => {
    limit = { reported: '0.22910004', currencyCode: 'BTC', accepted: '0.2' }
    const error = await getProviderError(
      makePlugin().fetchQuotes(
        makeRequest({ amountQuery: { maxExchangeAmount: '1.5' } })
      )
    )

    expect(error.quoteError.errorType).toBe('overLimit')
    expect(quoteBodies()).toHaveLength(2)
  })
})

describe('paybisRampPlugin sell payment redirect', () => {
  const paymentUrl = `${RETURN_URL_PAYMENT}?requestId=request-id`
  const navigate = jest.fn((route: string, params: unknown) => {})
  // Popping the widget closes its WebView, as the scene's beforeRemove does:
  const pop = jest.fn(() => {
    const webViews = paramsFor<FiatPluginOpenWebViewParams>('guiPluginWebView')
    webViews[webViews.length - 1]?.onClose()
  })

  // eslint-disable-next-line @typescript-eslint/consistent-type-assertions
  const signedTx = { txid: 'txid' } as EdgeTransaction

  const paramsFor = <T>(route: string): T[] =>
    navigate.mock.calls
      .filter(([name]) => name === route)
      .map(([, params]) => params as T)

  /** Checks the widget opened again once, for the same order. */
  const expectReopenedOnce = (): FiatPluginOpenWebViewParams => {
    expect(pop).toHaveBeenCalledTimes(1)
    const webViews = paramsFor<FiatPluginOpenWebViewParams>('guiPluginWebView')
    expect(webViews).toHaveLength(2)
    expect(webViews[1].url).toContain('requestId=request-id')
    expect(webViews[1].url).not.toContain('oneTimeToken')
    return webViews[1]
  }

  /** Checks the widget closed once, with no new widget opened. */
  const expectClosedOnce = (): void => {
    expect(pop).toHaveBeenCalledTimes(1)
    expect(paramsFor('guiPluginWebView')).toHaveLength(1)
  }

  /** Approves a sell quote and returns the widget's WebView params. */
  const openWidget = async (
    onLogEvent?: RampPluginConfig['onLogEvent']
  ): Promise<FiatPluginOpenWebViewParams> => {
    const navigation = {
      navigate,
      pop
    } as unknown as RampPluginConfig['navigation']
    const quotes = await makePlugin(navigation, onLogEvent).fetchQuotes(
      makeRequest({ amountQuery: { exchangeAmount: '0.001' } })
    )
    await quotes[0].approveQuote({ coreWallet })
    const [webView] = paramsFor<FiatPluginOpenWebViewParams>('guiPluginWebView')
    return webView
  }

  withRealTimers()

  beforeEach(() => {
    navigate.mockClear()
    pop.mockClear()
    broadcastTx.mockReset()
    broadcastTx.mockImplementation(async (tx: EdgeTransaction) => tx)
    jest.mocked(showError).mockClear()
    jest.mocked(showToast).mockClear()
  })

  afterEach(() => {
    expect(showError).not.toHaveBeenCalled()
  })

  it('opens the send scene once for a refused redirect, and Back closes the widget', async () => {
    const webView = await openWidget()
    expect(webView.url).toContain('oneTimeToken=ott')

    expect(webView.onShouldStartLoad?.(paymentUrl)).toBe(false)
    expect(webView.onShouldStartLoad?.(paymentUrl)).toBe(false)
    await settle()
    const sends = paramsFor<SendScene2Params>('send2')
    expect(sends).toHaveLength(1)
    expect(sends[0].spendInfo?.spendTargets).toMatchObject([
      { nativeAmount: '100000', publicAddress: 'deposit-address' }
    ])

    sends[0].onBack?.()
    await settle()
    expectClosedOnce()
    expect(showToast).not.toHaveBeenCalled()
  })

  it('closes the widget when the send scene sends nothing', async () => {
    const webView = await openWidget()

    expect(webView.onShouldStartLoad?.(paymentUrl)).toBe(false)
    await settle()
    const [send] = paramsFor<SendScene2Params>('send2')
    await send.onDone?.(null)
    await settle()

    expectClosedOnce()
    expect(showToast).toHaveBeenCalledTimes(1)
  })

  it('opens the send scene once for a redirect that loads anyway', async () => {
    const webView = await openWidget()

    await webView.onUrlChange?.(paymentUrl)
    await webView.onUrlChange?.(paymentUrl)
    await webView.onUrlChange?.(paymentUrl)
    await settle()
    const sends = paramsFor<SendScene2Params>('send2')
    expect(sends).toHaveLength(1)

    // Back closes the widget along with the redirect page:
    sends[0].onBack?.()
    await settle()
    expectClosedOnce()

    // A report from the closed page opens nothing:
    await webView.onUrlChange?.(paymentUrl)
    await settle()
    expect(paramsFor('send2')).toHaveLength(1)
  })

  it('opens the send scene once when the refusal comes too late', async () => {
    const webView = await openWidget()

    expect(webView.onShouldStartLoad?.(paymentUrl)).toBe(false)
    await webView.onUrlChange?.(paymentUrl)
    await webView.onUrlChange?.(paymentUrl)
    await settle()
    const sends = paramsFor<SendScene2Params>('send2')
    expect(sends).toHaveLength(1)

    sends[0].onBack?.()
    await settle()
    expectClosedOnce()
  })

  it('names the asset when Paybis asks for one Edge does not map', async () => {
    paymentAssetId = 'NEWCOIN'
    const webView = await openWidget()

    expect(webView.onShouldStartLoad?.(paymentUrl)).toBe(false)
    await settle()

    expect(paramsFor('send2')).toHaveLength(0)
    expectClosedOnce()
    expect(showError).toHaveBeenCalledWith(
      new Error('Unknown Paybis asset NEWCOIN')
    )
    // Expected here, so the shared check below stays quiet:
    jest.mocked(showError).mockClear()
  })

  it('opens nothing when the user leaves the widget during the payment-details fetch', async () => {
    const webView = await openWidget()
    let releaseDetails = (): void => {}
    paymentDetailsHeld = new Promise<void>(resolve => {
      releaseDetails = resolve
    })

    expect(webView.onShouldStartLoad?.(paymentUrl)).toBe(false)
    await settle()
    webView.onClose()
    releaseDetails()
    await settle()

    expect(paramsFor('send2')).toHaveLength(0)
    expect(pop).not.toHaveBeenCalled()
  })

  it('opens nothing when the payment-details fetch fails after the user left the widget', async () => {
    const webView = await openWidget()
    let failDetails = (): void => {}
    paymentDetailsHeld = new Promise<void>((resolve, reject) => {
      failDetails = () => {
        reject(new Error('payment-details failed'))
      }
    })

    expect(webView.onShouldStartLoad?.(paymentUrl)).toBe(false)
    await settle()
    webView.onClose()
    failDetails()
    await settle()

    expect(paramsFor('send2')).toHaveLength(0)
    expect(pop).not.toHaveBeenCalled()
  })

  it('opens the widget again without the one-time token after a send', async () => {
    const webView = await openWidget()
    expect(webView.url).toContain('oneTimeToken=ott')

    expect(webView.onShouldStartLoad?.(paymentUrl)).toBe(false)
    await settle()
    const [send] = paramsFor<SendScene2Params>('send2')
    // eslint-disable-next-line @typescript-eslint/consistent-type-assertions
    await send.onDone?.(null, { txid: 'txid' } as EdgeTransaction)
    await settle()

    expectReopenedOnce()
  })

  it('logs the sale and its saved action under the Paybis provider id', async () => {
    const onLogEvent = jest.fn()
    const webView = await openWidget(onLogEvent)

    expect(webView.onShouldStartLoad?.(paymentUrl)).toBe(false)
    await settle()
    const [send] = paramsFor<SendScene2Params>('send2')
    expect(send.spendInfo?.savedAction).toMatchObject({
      fiatPlugin: { providerId: 'paybis' }
    })
    // eslint-disable-next-line @typescript-eslint/consistent-type-assertions
    await send.onDone?.(null, { txid: 'txid' } as EdgeTransaction)
    await settle()

    expect(onLogEvent).toHaveBeenCalledWith(
      'Sell_Success',
      expect.objectContaining({
        conversionValues: expect.objectContaining({ fiatProviderId: 'paybis' })
      })
    )
  })

  it('finishes the sale when Back follows a broadcast that went through', async () => {
    const onLogEvent = jest.fn()
    const webView = await openWidget(onLogEvent)

    expect(webView.onShouldStartLoad?.(paymentUrl)).toBe(false)
    await settle()
    const [send] = paramsFor<SendScene2Params>('send2')
    // A step after the broadcast fails, so the send scene stays open on its
    // error card and the user leaves with Back:
    await send.alternateBroadcast?.(signedTx)
    send.onBack?.()
    await settle()

    expect(onLogEvent).toHaveBeenCalledWith('Sell_Success', expect.anything())
    expectReopenedOnce()
    expect(showToast).not.toHaveBeenCalled()
  })

  it('opens the widget again when Back follows a broadcast that failed', async () => {
    const webView = await openWidget()
    broadcastTx.mockRejectedValue(new Error('broadcast timed out'))

    expect(webView.onShouldStartLoad?.(paymentUrl)).toBe(false)
    await settle()
    const [send] = paramsFor<SendScene2Params>('send2')
    await expect(send.alternateBroadcast?.(signedTx)).rejects.toThrow(
      'broadcast timed out'
    )
    send.onBack?.()
    await settle()

    expectReopenedOnce()
  })

  it('closes the widget when the wallet refuses the spend', async () => {
    const webView = await openWidget()
    broadcastTx.mockRejectedValue(new PendingFundsError())

    expect(webView.onShouldStartLoad?.(paymentUrl)).toBe(false)
    await settle()
    const [send] = paramsFor<SendScene2Params>('send2')
    await expect(send.alternateBroadcast?.(signedTx)).rejects.toThrow()
    send.onBack?.()
    await settle()

    expectClosedOnce()
  })

  it('refuses a broadcast that comes after Back', async () => {
    const webView = await openWidget()

    expect(webView.onShouldStartLoad?.(paymentUrl)).toBe(false)
    await settle()
    const [send] = paramsFor<SendScene2Params>('send2')
    send.onBack?.()
    await settle()
    await expect(send.alternateBroadcast?.(signedTx)).rejects.toThrow()

    expect(broadcastTx).not.toHaveBeenCalled()
    expectClosedOnce()
  })

  it('opens the widget again when a step after the send throws', async () => {
    const webView = await openWidget(() => {
      throw new Error('log failed')
    })

    expect(webView.onShouldStartLoad?.(paymentUrl)).toBe(false)
    await settle()
    const [send] = paramsFor<SendScene2Params>('send2')
    const tx = await send.alternateBroadcast?.(signedTx)
    await send.onDone?.(null, tx)
    await settle()

    expectReopenedOnce()
    expect(showError).toHaveBeenCalledTimes(1)
    jest.mocked(showError).mockClear()
  })
})

describe('paybisRampPlugin display-name buy methods', () => {
  /**
   * Each country and fiat, with the display-name types it quotes and the
   * method IDs it quotes them under.
   */
  const methodQuotes: Array<[string, string, FiatPaymentType[], string[]]> = [
    ['PL', 'PLN', ['blik'], ['test-id-blik']],
    ['AT', 'EUR', ['eps', 'klarna'], ['test-id-eps', 'test-id-klarna-eur']],
    [
      'PT',
      'EUR',
      ['mbway', 'multibanco'],
      ['test-id-mbway', 'test-id-multibanco']
    ],
    ['SE', 'SEK', ['klarna', 'swish'], ['test-id-klarna-sek', 'test-id-swish']],
    [
      'BE',
      'EUR',
      ['bancontact', 'belfius', 'klarna'],
      ['test-id-bancontact', 'test-id-belfius', 'test-id-klarna-eur']
    ],
    ['IT', 'EUR', ['bancomatpay'], ['test-id-bancomatpay']],
    ['NL', 'EUR', ['ideal', 'klarna'], ['test-id-ideal', 'test-id-klarna-eur']]
  ]

  /** Countries and fiats where these method IDs are never quoted. */
  const unquotedMethods: Array<[string, string, string[]]> = [
    ['DE', 'PLN', ['test-id-blik']],
    [
      'SE',
      'EUR',
      ['test-id-klarna-eur', 'test-id-klarna-sek', 'test-id-swish']
    ],
    ['PT', 'EUR', ['test-id-klarna-eur', 'test-id-klarna-sek']]
  ]

  it.each(methodQuotes)(
    'quotes in %s with %s the types %j under the IDs from the pairs reply',
    async (countryCode, fiat, paymentTypes, methodIds) => {
      buyMethods = [
        ...fakePaybisLiveBuyMethods,
        ...fakePaybisDisplayNameBuyMethods
      ]
      answeredIds = DISPLAY_NAME_IDS
      const quotes = await makePlugin().fetchQuotes(
        makeBuyRequest(countryCode, fiat)
      )

      expect(sortStrings(quotes.map(quote => quote.paymentType))).toEqual(
        sortStrings(paymentTypes)
      )
      const displayNameBodies = quoteBodies().filter(body =>
        DISPLAY_NAME_IDS.includes(body.paymentMethod ?? '')
      )
      expect(
        sortStrings(displayNameBodies.map(body => body.paymentMethod ?? ''))
      ).toEqual(sortStrings(methodIds))
      for (const body of displayNameBodies) {
        expect(body.currencyCodeFrom).toBe(fiat)
      }
      for (const quote of quotes) {
        expect(quote.settlementRange).toEqual(
          quote.paymentType === 'klarna'
            ? KLARNA_SETTLEMENT
            : INSTANT_SETTLEMENT
        )
      }
    }
  )

  it.each(unquotedMethods)(
    'sends no quote request in %s with %s for %j',
    async (countryCode, fiat, methodIds) => {
      buyMethods = [
        ...fakePaybisLiveBuyMethods,
        ...fakePaybisDisplayNameBuyMethods
      ]
      answeredIds = [CREDIT_BUY, ...DISPLAY_NAME_IDS]
      const quotes = await makePlugin().fetchQuotes(
        makeBuyRequest(countryCode, fiat)
      )

      expect(quotes.map(quote => quote.paymentType)).toContain('credit')
      const quotedIds = quoteBodies().map(body => body.paymentMethod)
      for (const methodId of methodIds) {
        expect(quotedIds).not.toContain(methodId)
      }
    }
  )

  it('sends no quote request for a crypto the method does not list', async () => {
    // The card lists Litecoin with PLN, while BLIK lists only Bitcoin:
    buyMethods = [
      {
        name: CREDIT_BUY,
        displayName: 'Credit/Debit Card',
        pairs: [{ from: 'PLN', to: [{ currencyCode: 'LTC' }] }]
      },
      ...fakePaybisDisplayNameBuyMethods
    ]
    answeredIds = [CREDIT_BUY, ...DISPLAY_NAME_IDS]
    const quotes = await makePlugin().fetchQuotes({
      ...makeBuyRequest('PL', 'PLN'),
      wallet: litecoinWallet,
      displayCurrencyCode: 'LTC'
    })

    expect(quotes.map(quote => quote.paymentType)).toContain('credit')
    expect(quoteBodies().map(body => body.paymentMethod)).not.toContain(
      'test-id-blik'
    )
  })

  it('quotes no display-name method for the recorded live reply in NL with EUR', async () => {
    const listedIds = [
      APPLE_PAY_BUY,
      GOOGLE_PAY_BUY,
      NETELLER_BUY,
      PAYPAL_BUY,
      SEPA_BUY,
      SKRILL_BUY
    ]
    answeredIds = [CREDIT_BUY, REVOLUT_BUY, ...listedIds]
    const quotes = await makePlugin().fetchQuotes(makeBuyRequest('NL', 'EUR'))

    // The IDs of the types that pass their gates, the listed methods under
    // their own, and no SWIFT, which the reply does not list with EUR:
    expect(
      sortStrings(quoteBodies().map(body => body.paymentMethod ?? ''))
    ).toEqual(
      sortStrings([
        CREDIT_BUY,
        'method-id_bridgerpay_directa24_pix',
        'method-id_bridgerpay_directa24_pse',
        'method-id_bridgerpay_directa24_spei',
        REVOLUT_BUY,
        ...listedIds
      ])
    )
    expect(sortStrings(quotes.map(quote => quote.paymentType))).toEqual([
      'applepay',
      'credit',
      'googlepay',
      'neteller',
      'paypal',
      'revolut',
      'sepa',
      'skrill'
    ])
  })

  it('supports a Bitcoin buy with PLN in Poland but not in GB, then quotes BLIK on the pairs checkSupport fetched', async () => {
    buyMethods = fakePaybisDisplayNameBuyMethods
    answeredIds = ['test-id-blik']
    const plugin = makePlugin()
    const request = (countryCode: string): RampCheckSupportRequest => ({
      direction: 'buy',
      regionCode: { countryCode },
      fiatAsset: { currencyCode: 'PLN' },
      cryptoAsset: { pluginId: 'bitcoin', tokenId: null }
    })

    expect(await plugin.checkSupport(request('PL'))).toEqual({
      supported: true,
      supportedAmountTypes: ['fiat', 'crypto']
    })
    expect(await plugin.checkSupport(request('GB'))).toEqual({
      supported: false
    })

    // The app quotes only with a plugin whose checkSupport passed, so the
    // quote runs on the buy pairs that checkSupport fetched:
    const quotes = await plugin.fetchQuotes(makeBuyRequest('PL', 'PLN'))
    expect(quotes.map(quote => quote.paymentType)).toEqual(['blik'])
  })

  it("reports a display-name method's minimum as an under-limit error", async () => {
    buyMethods = fakePaybisDisplayNameBuyMethods
    answeredIds = []
    errorMessages = {
      'test-id-blik': 'You have to buy or sell at least 20 PLN per order'
    }
    const error = await getProviderError(
      makePlugin().fetchQuotes(makeBuyRequest('PL', 'PLN', '10'))
    )

    expect(error.quoteError).toMatchObject({
      errorType: 'underLimit',
      errorAmount: 20,
      displayCurrencyCode: 'PLN'
    })
  })

  describe('approval', () => {
    withRealTimers()

    afterEach(() => {
      jest.restoreAllMocks()
    })

    it('orders a BLIK quote under its ID and opens the widget', async () => {
      const showSafariView = jest.spyOn(SafariView, 'show')
      buyMethods = fakePaybisDisplayNameBuyMethods
      answeredIds = ['test-id-blik']
      const [quote] = await makePlugin().fetchQuotes(
        makeBuyRequest('PL', 'PLN', '1000')
      )
      expect(quote.paymentType).toBe('blik')

      await quote.approveQuote({ coreWallet })
      await quote.closeQuote()

      expect(bodiesSentTo('/v2/public/request')).toEqual([
        expect.objectContaining({
          flow: 'buyCrypto',
          paymentMethod: 'test-id-blik',
          quoteId: 'quote-id'
        })
      ])
      expect(showSafariView).toHaveBeenCalledTimes(1)
      expect(showSafariView.mock.calls[0][0].url).toMatch(
        /^https:\/\/widget\.paybis\.com\?requestId=request-id&/
      )
    })

    it('tells the user that a returned buy failed, and logs no sale', async () => {
      const register = jest.spyOn(rampDeeplinkManager, 'register')
      const onLogEvent = jest.fn<RampPluginConfig['onLogEvent']>()
      jest.mocked(showToast).mockClear()
      const [quote] = await makePlugin(undefined, onLogEvent).fetchQuotes(
        makeBuyRequest('US', 'USD')
      )
      await quote.approveQuote({ coreWallet })
      const [direction, providerId, handler] = register.mock.calls[0]

      await handler({
        type: 'ramp',
        direction,
        providerId,
        path: '',
        query: { transactionStatus: 'failure' },
        uri: 'https://return.edge.app/ramp/buy/paybis?transactionStatus=failure'
      })
      await quote.closeQuote()

      expect(showToast).toHaveBeenCalledWith(
        lstrings.fiat_plugin_buy_failed_try_again,
        expect.any(Number)
      )
      expect(onLogEvent).not.toHaveBeenCalled()
    })
  })
})

describe('paybisRampPlugin Apple Pay and Google Pay buys', () => {
  withRealTimers()

  beforeEach(() => {
    answeredIds = [CREDIT_BUY, APPLE_PAY_BUY, GOOGLE_PAY_BUY]
    jest.spyOn(SafariView, 'show')
  })

  afterEach(() => {
    jest.restoreAllMocks()
  })

  it('quotes and orders each under its own ID where the pairs list it for the fiat and crypto', async () => {
    const quotes = await makePlugin().fetchQuotes(makeBuyRequest('US', 'USD'))

    expect(countQuotedUnder(APPLE_PAY_BUY)).toBe(1)
    expect(countQuotedUnder(GOOGLE_PAY_BUY)).toBe(1)
    // Only the card itself quotes under the card's ID:
    expect(countQuotedUnder(CREDIT_BUY)).toBe(1)
    expect(await orderMethodIds(quotes, ['applepay', 'googlepay'])).toEqual([
      APPLE_PAY_BUY,
      GOOGLE_PAY_BUY
    ])
  })

  it('orders under the method ID the quote reply carries, not the requested one', async () => {
    replyIds = { [APPLE_PAY_BUY]: 'method-id-reply-apple-pay' }
    const quotes = await makePlugin().fetchQuotes(makeBuyRequest('US', 'USD'))

    expect(countQuotedUnder(APPLE_PAY_BUY)).toBe(1)
    expect(await orderMethodIds(quotes, ['applepay'])).toEqual([
      'method-id-reply-apple-pay'
    ])
  })

  it('quotes and orders each under the card ID with a fiat the pairs do not list it with', async () => {
    // Here Apple Pay and Google Pay buy Bitcoin with EUR only:
    buyMethods = fakePaybisLiveBuyMethods.map(method =>
      method.name === APPLE_PAY_BUY || method.name === GOOGLE_PAY_BUY
        ? { ...method, pairs: [{ from: 'EUR', to: [{ currencyCode: 'BTC' }] }] }
        : method
    )
    const quotes = await makePlugin().fetchQuotes(makeBuyRequest('US', 'USD'))

    expect(countQuotedUnder(APPLE_PAY_BUY)).toBe(0)
    expect(countQuotedUnder(GOOGLE_PAY_BUY)).toBe(0)
    expect(countQuotedUnder(CREDIT_BUY)).toBe(3)
    expect(await orderMethodIds(quotes, ['applepay', 'googlepay'])).toEqual([
      CREDIT_BUY,
      CREDIT_BUY
    ])
  })

  it('quotes and orders each under the card ID for a crypto the pairs do not list it with', async () => {
    // Here the card buys Litecoin with USD, and Apple Pay and Google Pay
    // only Bitcoin:
    buyMethods = fakePaybisLiveBuyMethods.map(method =>
      method.name === CREDIT_BUY
        ? { ...method, pairs: [{ from: 'USD', to: [{ currencyCode: 'LTC' }] }] }
        : method
    )
    const quotes = await makePlugin().fetchQuotes({
      ...makeBuyRequest('US', 'USD'),
      wallet: litecoinWallet,
      displayCurrencyCode: 'LTC'
    })

    expect(countQuotedUnder(APPLE_PAY_BUY)).toBe(0)
    expect(countQuotedUnder(GOOGLE_PAY_BUY)).toBe(0)
    expect(countQuotedUnder(CREDIT_BUY)).toBe(3)
    expect(await orderMethodIds(quotes, ['applepay', 'googlepay'])).toEqual([
      CREDIT_BUY,
      CREDIT_BUY
    ])
  })
})

describe('paybisRampPlugin live buy methods', () => {
  /**
   * Each new buy type, with its method ID and a country and fiat the
   * recorded reply lists it with.
   */
  const newBuys: Array<[FiatPaymentType, string, string, string]> = [
    ['neteller', NETELLER_BUY, 'DE', 'EUR'],
    ['paypal', PAYPAL_BUY, 'PL', 'PLN'],
    ['sepa', SEPA_BUY, 'FR', 'EUR'],
    ['skrill', SKRILL_BUY, 'US', 'USD'],
    ['wire', SWIFT_BUY, 'SE', 'SEK']
  ]

  withRealTimers()

  beforeEach(() => {
    jest.spyOn(SafariView, 'show')
  })

  afterEach(() => {
    jest.restoreAllMocks()
  })

  it.each(newBuys)(
    'quotes and orders a %s buy under %s in %s with %s',
    async (paymentType, methodId, countryCode, fiat) => {
      answeredIds = [methodId]
      const quotes = await makePlugin().fetchQuotes(
        makeBuyRequest(countryCode, fiat)
      )

      expect(quotes.map(quote => quote.paymentType)).toEqual([paymentType])
      expect(quotes[0].settlementRange).toEqual(
        paymentType === 'wire'
          ? SWIFT_SETTLEMENT
          : getSettlementRange(paymentType, 'buy')
      )
      expect(
        quoteBodies().filter(body => body.paymentMethod === methodId)
      ).toEqual([
        expect.objectContaining({
          currencyCodeFrom: fiat,
          currencyCodeTo: 'BTC'
        })
      ])
      expect(await orderMethodIds(quotes, [paymentType])).toEqual([methodId])
    }
  )

  it('leaves the wire range other providers share', () => {
    expect(getSettlementRange('wire', 'buy')).not.toEqual(SWIFT_SETTLEMENT)
  })

  it.each<[string, string, string[], string[]]>([
    // SWIFT lists no EUR:
    [
      'DE',
      'EUR',
      [NETELLER_BUY, PAYPAL_BUY, SEPA_BUY, SKRILL_BUY],
      [SWIFT_BUY]
    ],
    // SEPA, Skrill and Neteller list no PLN:
    ['PL', 'PLN', [PAYPAL_BUY, SWIFT_BUY], [NETELLER_BUY, SEPA_BUY, SKRILL_BUY]]
  ])(
    'buys in %s with %s under %j, and sends nothing under %j, which the reply does not list with that fiat',
    async (countryCode, fiat, quotedIds, unquotedIds) => {
      answeredIds = quotedIds
      await makePlugin().fetchQuotes(makeBuyRequest(countryCode, fiat))

      for (const methodId of quotedIds) {
        expect(countQuotedUnder(methodId)).toBe(1)
      }
      for (const methodId of unquotedIds) {
        expect(countQuotedUnder(methodId)).toBe(0)
      }
    }
  )

  it("quotes every type at once, in the types' order", async () => {
    answeredIds = [
      APPLE_PAY_BUY,
      CREDIT_BUY,
      GOOGLE_PAY_BUY,
      NETELLER_BUY,
      PAYPAL_BUY,
      REVOLUT_BUY,
      SEPA_BUY,
      SKRILL_BUY
    ]
    // Apple Pay comes first. Quoting in turn would wait on its reply:
    let releaseApplePay = (): void => {}
    quoteReplyHeld = async methodId => {
      if (methodId !== APPLE_PAY_BUY) return
      await new Promise<void>(resolve => {
        releaseApplePay = resolve
      })
    }
    const quotesPromise = makePlugin().fetchQuotes(makeBuyRequest('NL', 'EUR'))
    await settle()

    // Skrill, a later type, is asked for before Apple Pay's reply:
    expect(countQuotedUnder(SKRILL_BUY)).toBe(1)

    releaseApplePay()
    const quotes = await quotesPromise
    expect(quotes.map(quote => quote.paymentType)).toEqual([
      'applepay',
      'credit',
      'googlepay',
      'neteller',
      'paypal',
      'revolut',
      'sepa',
      'skrill'
    ])
  })

  it('sends no buy request under a new method for a crypto the reply does not list it with', async () => {
    // Here the card buys Litecoin with EUR, and the other methods only
    // Bitcoin:
    buyMethods = fakePaybisLiveBuyMethods.map(method =>
      method.name === CREDIT_BUY
        ? { ...method, pairs: [{ from: 'EUR', to: [{ currencyCode: 'LTC' }] }] }
        : method
    )
    const quotes = await makePlugin().fetchQuotes({
      ...makeBuyRequest('DE', 'EUR'),
      wallet: litecoinWallet,
      displayCurrencyCode: 'LTC'
    })

    expect(quotes.map(quote => quote.paymentType)).toContain('credit')
    for (const methodId of [
      NETELLER_BUY,
      PAYPAL_BUY,
      SEPA_BUY,
      SKRILL_BUY,
      SWIFT_BUY
    ]) {
      expect(countQuotedUnder(methodId)).toBe(0)
    }
  })
})

describe('paybisRampPlugin payouts outside the US', () => {
  /**
   * Each new payout type, with its method ID and a country and fiat the
   * recorded reply lists it with.
   */
  const newPayouts: Array<[FiatPaymentType, string, string, string]> = [
    ['neteller', NETELLER_SELL, 'DE', 'EUR'],
    ['sepa', SEPA_SELL, 'FR', 'EUR'],
    ['skrill', SKRILL_SELL, 'CA', 'USD'],
    ['wire', SWIFT_SELL, 'PL', 'PLN']
  ]

  /** A plugin whose sell quotes can open the sell widget. */
  const makeSellPlugin = (): RampPlugin =>
    makePlugin({
      navigate: jest.fn(),
      pop: jest.fn()
    } as unknown as RampPluginConfig['navigation'])

  /** A request to check a Bitcoin sell's support in the country. */
  const sellSupportRequest = (
    countryCode: string,
    fiat: string
  ): RampCheckSupportRequest => ({
    direction: 'sell',
    regionCode: { countryCode },
    fiatAsset: { currencyCode: fiat },
    cryptoAsset: { pluginId: 'bitcoin', tokenId: null }
  })

  withRealTimers()

  it.each(newPayouts)(
    'quotes and orders a %s sell under %s in %s with %s',
    async (paymentType, methodId, countryCode, fiat) => {
      answeredIds = [methodId]
      const quotes = await makeSellPlugin().fetchQuotes(
        makeSellRequest(countryCode, fiat)
      )

      expect(quotes.map(quote => quote.paymentType)).toEqual([paymentType])
      expect(quotes[0].settlementRange).toEqual(
        paymentType === 'wire'
          ? SWIFT_SETTLEMENT
          : getSettlementRange(paymentType, 'sell')
      )
      expect(
        quoteBodies().filter(body => body.payoutMethod === methodId)
      ).toEqual([
        expect.objectContaining({
          currencyCodeFrom: 'BTC',
          currencyCodeTo: fiat
        })
      ])
      expect(await orderMethodIds(quotes, [paymentType])).toEqual([methodId])
    }
  )

  it('orders a sell under the payout ID the quote reply carries, not the requested one', async () => {
    answeredIds = [SEPA_SELL]
    replyIds = { [SEPA_SELL]: 'method-id-reply-sepa-out' }
    const quotes = await makeSellPlugin().fetchQuotes(
      makeSellRequest('FR', 'EUR')
    )

    expect(countQuotedUnder(SEPA_SELL)).toBe(1)
    expect(await orderMethodIds(quotes, ['sepa'])).toEqual([
      'method-id-reply-sepa-out'
    ])
  })

  it('leaves the wire sell range other providers share', () => {
    expect(getSettlementRange('wire', 'sell')).not.toEqual(SWIFT_SETTLEMENT)
  })

  it.each<[string, string, string[], string[]]>([
    // Only SWIFT pays out in PLN:
    ['PL', 'PLN', [SWIFT_SELL], [NETELLER_SELL, SEPA_SELL, SKRILL_SELL]],
    // SEPA pays out in EUR only:
    ['DE', 'USD', [NETELLER_SELL, SKRILL_SELL, SWIFT_SELL], [SEPA_SELL]]
  ])(
    'sells in %s for %s under %j, and sends nothing under %j, which the reply does not list with that fiat',
    async (countryCode, fiat, quotedIds, unquotedIds) => {
      answeredIds = quotedIds
      await makePlugin().fetchQuotes(makeSellRequest(countryCode, fiat))

      for (const methodId of quotedIds) {
        expect(countQuotedUnder(methodId)).toBe(1)
      }
      for (const methodId of unquotedIds) {
        expect(countQuotedUnder(methodId)).toBe(0)
      }
    }
  )

  it('sends no sell request under a new payout for a crypto the reply does not list it with', async () => {
    // Here SWIFT pays out for Litecoin, and the other payouts only for
    // Bitcoin:
    sellMethods = fakePaybisLiveSellMethods.map(method =>
      method.name === SWIFT_SELL
        ? { ...method, pairs: [{ fromAssetId: 'LTC', to: ['EUR'] }] }
        : method
    )
    answeredIds = [SWIFT_SELL]
    const quotes = await makePlugin().fetchQuotes({
      ...makeSellRequest('DE', 'EUR'),
      wallet: litecoinWallet,
      displayCurrencyCode: 'LTC'
    })

    expect(quotes.map(quote => quote.paymentType)).toEqual(['wire'])
    for (const methodId of [NETELLER_SELL, SEPA_SELL, SKRILL_SELL]) {
      expect(countQuotedUnder(methodId)).toBe(0)
    }
  })

  it('sells only to the card in the US', async () => {
    answeredIds = [
      CREDIT_SELL,
      NETELLER_SELL,
      SEPA_SELL,
      SKRILL_SELL,
      SWIFT_SELL
    ]
    const quotes = await makePlugin().fetchQuotes(makeSellRequest('US', 'USD'))

    expect(quotes.map(quote => quote.paymentType)).toEqual(['credit'])
    expect(quoteBodies().map(body => body.payoutMethod)).toEqual([CREDIT_SELL])
  })

  it('sells to the new payouts, and not to the card, outside the US', async () => {
    answeredIds = [
      CREDIT_SELL,
      NETELLER_SELL,
      SEPA_SELL,
      SKRILL_SELL,
      SWIFT_SELL
    ]
    const quotes = await makePlugin().fetchQuotes(makeSellRequest('DE', 'EUR'))

    expect(sortStrings(quotes.map(quote => quote.paymentType))).toEqual([
      'neteller',
      'sepa',
      'skrill',
      'wire'
    ])
    expect(countQuotedUnder(CREDIT_SELL)).toBe(0)
  })

  it('supports buys and sells outside the US, and neither in GB', async () => {
    const plugin = makePlugin()
    const request = (
      direction: 'buy' | 'sell',
      countryCode: string
    ): RampCheckSupportRequest => ({
      direction,
      regionCode: { countryCode },
      fiatAsset: { currencyCode: 'EUR' },
      cryptoAsset: { pluginId: 'bitcoin', tokenId: null }
    })

    for (const direction of ['buy', 'sell'] as const) {
      expect(await plugin.checkSupport(request(direction, 'DE'))).toEqual({
        supported: true,
        supportedAmountTypes: ['fiat', 'crypto']
      })
      expect(await plugin.checkSupport(request(direction, 'GB'))).toEqual({
        supported: false
      })
    }
  })

  it('supports a sell only for a fiat that an allowed payout lists', async () => {
    const plugin = makePlugin()

    // Only the Mexico payout, which no Paybis sell offers, lists MXN:
    expect(await plugin.checkSupport(sellSupportRequest('MX', 'MXN'))).toEqual({
      supported: false
    })
    expect(await plugin.fetchQuotes(makeSellRequest('MX', 'MXN'))).toEqual([])
    expect(quoteBodies()).toEqual([])
    // SWIFT, Skrill and Neteller pay out in USD outside the US:
    expect(await plugin.checkSupport(sellSupportRequest('MX', 'USD'))).toEqual({
      supported: true,
      supportedAmountTypes: ['fiat', 'crypto']
    })
    // In the US only the card pays out, and in USD only:
    expect(await plugin.checkSupport(sellSupportRequest('US', 'MXN'))).toEqual({
      supported: false
    })
    expect(await plugin.checkSupport(sellSupportRequest('US', 'USD'))).toEqual({
      supported: true,
      supportedAmountTypes: ['fiat', 'crypto']
    })
  })
})
