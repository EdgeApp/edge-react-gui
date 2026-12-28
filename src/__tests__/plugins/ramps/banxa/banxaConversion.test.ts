import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest
} from '@jest/globals'
import type { EdgeCurrencyWallet } from 'edge-core-js'

import type {
  FiatPluginUi,
  FiatPluginUtils
} from '../../../../plugins/gui/fiatPluginTypes'
import { banxaProvider } from '../../../../plugins/gui/providers/banxaProvider'
import type { FiatPluginOpenWebViewParams } from '../../../../plugins/gui/scenes/FiatPluginWebView'
import { banxaRampPlugin } from '../../../../plugins/ramps/banxa/banxaRampPlugin'
import type { RampPluginConfig } from '../../../../plugins/ramps/rampPluginTypes'
import { openExternalWebView } from '../../../../plugins/ramps/utils/webViewUtils'
import { btcCurrencyInfo } from '../../../../util/fake/fakeBtcInfo'
import { makeFakeCurrencyConfig } from '../../../../util/fake/fakeCurrencyConfig'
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
jest.mock('../../../../plugins/ramps/utils/webViewUtils', () => ({
  openExternalWebView: jest.fn(async () => 'deeplink-token')
}))
jest.mock('../../../../util/attestation', () => ({
  attestedJsonHeaders: async () => ({})
}))
jest.mock('../../../../util/network', () => ({
  infoServerData: {},
  fetchInfo: async () => ({
    ok: true,
    json: async () => ({ signature: 'signature' })
  })
}))

type Direction = 'buy' | 'sell'

/** Makes the fake API answer with a failed status. */
class FailedReply {
  constructor(readonly status: number, readonly body: string) {}
}

const API_URL = 'https://banxa.test'
const STATUS_URL = `${API_URL}/status/order-id`
const POLL_MS = 3000

const currencyConfig = makeFakeCurrencyConfig(btcCurrencyInfo, {})
const wallet = {
  id: 'wallet-id',
  currencyInfo: btcCurrencyInfo,
  currencyConfig,
  getAddresses: async () => [
    { addressType: 'segwitAddress', publicAddress: 'bc1qsender' }
  ]
} as unknown as EdgeCurrencyWallet

const store = {
  deleteItem: async () => {},
  listItemIds: async () => [],
  getItem: async () => 'user-id',
  setItem: async () => {}
}

const makePaymentMethod = (id: number, paymentType: string): unknown => ({
  id,
  paymentType,
  name: paymentType,
  status: 'ACTIVE',
  type: 'type',
  supported_fiat: ['AUD'],
  supported_coin: ['BTC'],
  transaction_limits: [{ fiat_code: 'AUD', min: '10', max: '10000' }]
})

const makePrice = (paymentMethodId: number): unknown => ({
  payment_method_id: paymentMethodId,
  type: 'type',
  spot_price_fee: '0',
  spot_price_including_fee: '0',
  coin_amount: '0.001',
  coin_code: 'BTC',
  fiat_amount: '100',
  fiat_code: 'AUD',
  fee_amount: '0',
  network_fee: '0'
})

/** Replies to the two calls each test changes: the order poll and confirm. */
let getOrder: () => unknown
let confirmOrder: () => unknown
let hasPrices: boolean
/** Sends the payment, which stays open until this resolves. */
let sendPayment: () => Promise<{ txid: string }>
let requests: string[]

const fakeBanxaApi = (url: string, method: string): unknown => {
  const { pathname, searchParams } = new URL(url)
  if (pathname.endsWith('/countries')) {
    return { data: { countries: [{ country_code: 'AU' }] } }
  }
  if (pathname.endsWith('/states')) return { data: { states: [] } }
  if (pathname.includes('/api/coins/')) {
    const coins = [{ coin_code: 'BTC', blockchains: [{ code: 'BTC' }] }]
    return { data: { coins } }
  }
  if (pathname.includes('/api/fiats/')) {
    return { data: { fiats: [{ fiat_code: 'AUD' }] } }
  }
  if (pathname.endsWith('/payment-methods')) {
    const isSell = searchParams.has('source')
    const method = isSell
      ? makePaymentMethod(2, 'DIRECTCREDIT')
      : makePaymentMethod(1, 'PRIMERCC')
    return { data: { payment_methods: [method] } }
  }
  if (pathname.endsWith('/prices')) {
    const id = Number(searchParams.get('payment_method_id'))
    const prices = hasPrices ? [makePrice(id)] : []
    return { data: { spot_price: '100000', prices } }
  }
  if (pathname.endsWith('/confirm')) return confirmOrder()
  if (method === 'POST') {
    const order = { id: 'order-id', checkout_url: `${API_URL}/checkout` }
    return { data: { order } }
  }
  return getOrder()
}

const makeOrder = (status: string): unknown => ({
  data: {
    order: {
      id: 'order-id',
      coin_amount: 0.001,
      wallet_address: 'bc1qbanxa',
      status
    }
  }
})

interface Approved {
  /** Follows the return link of a buy. */
  followLink: (query: Record<string, string>) => Promise<void>
  /** Closes the sell widget. */
  onClose: () => void
  /** Reports a page the sell widget opened. */
  onUrlChange: (url: string) => Promise<void>
  logged: jest.Mock
  send: jest.Mock
  showError: jest.Mock
}

const request = {
  wallet,
  tokenId: null,
  displayCurrencyCode: 'BTC',
  fiatCurrencyCode: 'iso:AUD',
  amountType: 'fiat' as const,
  regionCode: { countryCode: 'AU' }
}

const approveWithRampPlugin = async (
  direction: Direction
): Promise<Approved> => {
  const logged = jest.fn()
  const send = jest.fn()
  let webViewParams: FiatPluginOpenWebViewParams | undefined
  const navigation = {
    pop: () => {},
    navigate: (
      scene: string,
      params: FiatPluginOpenWebViewParams & {
        onDone: (error: Error | null, tx: { txid: string }) => void
      }
    ) => {
      if (scene === 'guiPluginWebView') {
        webViewParams = params
        return
      }
      send()
      sendPayment()
        .then(tx => {
          params.onDone(null, tx)
        })
        .catch(() => {})
    }
  }
  const plugin = banxaRampPlugin({
    initOptions: { apiKey: 'key', hmacUser: 'user', apiUrl: API_URL },
    store,
    account: { currencyConfig: { bitcoin: currencyConfig } },
    navigation,
    onLogEvent: logged
  } as unknown as RampPluginConfig)
  const [quote] = await plugin.fetchQuotes({
    ...request,
    direction,
    amountQuery: { exchangeAmount: '100' }
  })
  await quote.approveQuote({ coreWallet: wallet })

  return {
    followLink: async query => {
      const [params] = jest.mocked(openExternalWebView).mock.lastCall ?? []
      await params?.deeplink?.handler({
        type: 'ramp',
        direction: 'buy',
        providerId: 'banxa',
        path: '',
        query,
        uri: 'edge://ramp/buy/banxa'
      })
    },
    onClose: () => {
      webViewParams?.onClose?.()
    },
    onUrlChange: async url => {
      await webViewParams?.onUrlChange?.(url)
    },
    logged,
    send,
    showError: mockShowError
  }
}

const approveWithLegacyProvider = async (
  direction: Direction
): Promise<Approved> => {
  const provider = await banxaProvider.makeProvider({
    deviceId: 'device-id',
    apiKeys: { apiKey: 'key', hmacUser: 'user', partnerUrl: API_URL },
    getTokenId: () => null,
    getTokenIdFromContract: () => undefined,
    io: { makeUuid: async () => 'uuid', store }
  })
  const assetQuery = {
    direction,
    paymentTypes: [
      direction === 'buy' ? ('credit' as const) : ('directtobank' as const)
    ],
    regionCode: request.regionCode
  }
  await provider.getSupportedAssets(assetQuery)
  const quote = await provider.getQuote({
    ...request,
    ...assetQuery,
    exchangeAmount: '100',
    pluginId: 'bitcoin',
    // eslint-disable-next-line @typescript-eslint/consistent-type-assertions
    pluginUtils: {} as FiatPluginUtils
  })

  const logged = jest.fn()
  const send = jest.fn(async () => await sendPayment())
  const showError = jest.fn(async () => {})
  let deeplinkHandler: ((link: unknown) => void) | undefined
  let webViewParams: FiatPluginOpenWebViewParams | undefined
  const showUi = {
    exitScene: async () => {},
    openExternalWebView: async (params: {
      deeplinkHandler: (link: unknown) => void
    }) => {
      deeplinkHandler = params.deeplinkHandler
    },
    openWebView: async (params: FiatPluginOpenWebViewParams) => {
      webViewParams = params
    },
    requestPermission: async () => true,
    send,
    showError,
    showToast: async () => {},
    trackConversion: logged
  } as unknown as FiatPluginUi
  await quote.approveQuote({ showUi, coreWallet: wallet })

  return {
    followLink: async query => {
      deeplinkHandler?.({ direction: 'buy', query, uri: 'edge://banxa' })
      await flushPromises()
    },
    onClose: () => {
      webViewParams?.onClose?.()
    },
    onUrlChange: async url => {
      await webViewParams?.onUrlChange?.(url)
      await flushPromises()
    },
    logged,
    send,
    showError
  }
}

const runPoll = async (): Promise<void> => {
  jest.advanceTimersByTime(POLL_MS)
  await flushPromises(300)
}

const originalFetch = global.fetch
beforeEach(() => {
  jest.useFakeTimers()
  mockShowError.mockClear()
  jest.mocked(openExternalWebView).mockClear()
  requests = []
  getOrder = () => makeOrder('waitingPayment')
  confirmOrder = () => ({})
  hasPrices = true
  sendPayment = async () => ({ txid: 'txid' })
  global.fetch = (async (url: string, init?: RequestInit) => {
    const { method = 'GET' } = init ?? {}
    requests.push(`${method} ${new URL(url).pathname}`)
    const reply = await fakeBanxaApi(url, method)
    return reply instanceof FailedReply
      ? { ok: false, status: reply.status, text: async () => reply.body }
      : { ok: true, json: async () => reply }
  }) as unknown as typeof fetch
})
afterEach(() => {
  jest.clearAllTimers()
  global.fetch = originalFetch
})

describe.each([
  ['ramp plugin', approveWithRampPlugin],
  ['legacy provider', approveWithLegacyProvider]
])('Banxa with the %s', (_name, approve) => {
  it('counts a buy whose return link has two question marks', async () => {
    const { followLink, logged } = await approve('buy')
    await followLink({ status: 'success?orderId=abc' })
    expect(logged).toHaveBeenCalledTimes(1)
    expect(logged).toHaveBeenCalledWith('Buy_Success', {
      conversionValues: expect.objectContaining({
        fiatProviderId: 'banxa',
        orderId: 'order-id'
      })
    })
  })

  it.each(['cancelled', 'failure'])(
    'counts nothing for a buy that ends as %s',
    async status => {
      const { followLink, logged, showError } = await approve('buy')
      await followLink({ status })
      expect(logged).not.toHaveBeenCalled()
      expect(showError).not.toHaveBeenCalled()
    }
  )

  it('reports a repeated poll failure once, then pays', async () => {
    const { logged, onUrlChange, send, showError } = await approve('sell')
    getOrder = () => {
      throw new Error('offline')
    }
    await onUrlChange(STATUS_URL)
    await runPoll()
    await runPoll()
    expect(showError).toHaveBeenCalledTimes(1)
    expect(showError).toHaveBeenCalledWith(new Error('offline'))
    expect(send).not.toHaveBeenCalled()

    getOrder = () => makeOrder('waitingPayment')
    await runPoll()
    expect(send).toHaveBeenCalledTimes(1)
    expect(logged).toHaveBeenCalledWith('Sell_Success', {
      conversionValues: expect.objectContaining({
        fiatProviderId: 'banxa',
        orderId: 'order-id'
      })
    })
  })

  it.each([
    ["Banxa's reason", '{"errors":{"title":"Order expired"}}', 'Order expired'],
    ['the reply text', '<html>', '<html>']
  ])('reports a failed reply with %s', async (_name, body, reason) => {
    const { onUrlChange, showError } = await approve('sell')
    getOrder = () => new FailedReply(502, body)
    await onUrlChange(STATUS_URL)
    await runPoll()
    expect(showError).toHaveBeenCalledTimes(1)
    expect(showError).toHaveBeenCalledWith(
      new Error(`Banxa: Unable to fetch api/orders/order-id: 502 ${reason}`)
    )
  })

  it('reports a second outage after a poll that worked', async () => {
    const { onUrlChange, showError } = await approve('sell')
    const offline = (): unknown => {
      throw new Error('offline')
    }
    await onUrlChange(STATUS_URL)
    for (const reply of [offline, () => makeOrder('pendingPayment'), offline]) {
      getOrder = reply
      await runPoll()
    }
    expect(showError).toHaveBeenCalledTimes(2)
  })

  it('opens one payment however long it takes', async () => {
    const { onUrlChange, send } = await approve('sell')
    sendPayment = async () => await new Promise(() => {})
    await onUrlChange(STATUS_URL)
    await runPoll()
    await runPoll()
    await runPoll()
    expect(send).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['the seller closes the widget', undefined],
    ['the sell is cancelled', 'https://edge.app/redirect/cancel/'],
    ['the sell fails', 'https://edge.app/redirect/fail/'],
    ['the sell succeeds', 'https://edge.app/redirect/success/']
  ])('opens no payment after %s during a poll', async (_name, returnUrl) => {
    const { onClose, onUrlChange, send, showError } = await approve('sell')
    let reply: (order: unknown) => void = () => {}
    getOrder = async () =>
      await new Promise(resolve => {
        reply = resolve
      })
    await onUrlChange(STATUS_URL)
    await runPoll()

    if (returnUrl == null) onClose()
    else await onUrlChange(returnUrl)
    reply(makeOrder('waitingPayment'))
    await runPoll()
    expect(send).not.toHaveBeenCalled()
    expect(showError).not.toHaveBeenCalled()
  })

  it('pays once and shows no error when only the confirm fails', async () => {
    const { logged, onUrlChange, send, showError } = await approve('sell')
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {})
    confirmOrder = () => new FailedReply(500, 'busy')
    await onUrlChange(STATUS_URL)
    await runPoll()
    expect(requests).toContain('POST /api/orders/order-id/confirm')
    expect(warn).toHaveBeenCalledWith(
      'Failed to confirm the banxa sell:',
      new Error('Banxa: Unable to fetch api/orders/order-id/confirm: 500 busy')
    )
    warn.mockRestore()

    // The status page can load again after the send:
    await onUrlChange(STATUS_URL)
    await runPoll()
    expect(send).toHaveBeenCalledTimes(1)
    expect(logged).toHaveBeenCalledTimes(1)
    expect(showError).not.toHaveBeenCalled()
  })
})

it('gives no legacy quote when Banxa has no price', async () => {
  hasPrices = false
  await expect(approveWithLegacyProvider('buy')).rejects.toMatchObject({
    quoteError: { errorType: 'assetUnsupported' }
  })
})
