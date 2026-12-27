import { afterEach, describe, expect, it, jest } from '@jest/globals'
import type { EdgeCurrencyWallet } from 'edge-core-js'
import { sprintf } from 'sprintf-js'

import { lstrings } from '../../../../locales/strings'
import type {
  FiatPluginUi,
  FiatPluginUtils
} from '../../../../plugins/gui/fiatPluginTypes'
import type {
  FiatProvider,
  FiatProviderQuote
} from '../../../../plugins/gui/fiatProviderTypes'
import {
  bityProvider,
  completeSellOrder
} from '../../../../plugins/gui/providers/bityProvider'
import type { FiatPluginAddressFormParams } from '../../../../plugins/gui/scenes/AddressFormScene'
import type { FiatPluginSepaFormParams } from '../../../../plugins/gui/scenes/SepaFormScene'
import { btcCurrencyInfo } from '../../../../util/fake/fakeBtcInfo'
import { makeFakeCurrencyConfig } from '../../../../util/fake/fakeCurrencyConfig'

jest.mock('../../../../components/services/AirshipInstance', () => ({
  showError: jest.fn(),
  showToast: jest.fn()
}))

const ORDER_ID = 'f4a1c2d0-1111-4222-8333-444455556666'

const order = {
  id: ORDER_ID,
  input: { amount: '0.01', currency: 'BTC', crypto_address: 'bc1qsender' },
  output: { amount: '950.25', currency: 'EUR' },
  payment_details: {
    crypto_address: 'bc1qbity',
    type: 'crypto_address' as const
  }
}

const wallet = {
  id: 'wallet-id',
  currencyInfo: btcCurrencyInfo,
  currencyConfig: makeFakeCurrencyConfig(btcCurrencyInfo)
} as unknown as EdgeCurrencyWallet

const makeFakeUi = (
  send: () => Promise<void>
): { showUi: FiatPluginUi; trackConversion: jest.Mock } => {
  const trackConversion = jest.fn()
  const showUi = { send, trackConversion } as unknown as FiatPluginUi
  return { showUi, trackConversion }
}

describe('Bity completeSellOrder', () => {
  it('logs the sale with the Bity order id after the send', async () => {
    const { showUi, trackConversion } = makeFakeUi(async () => {})
    await completeSellOrder(order, wallet, showUi, 'iso:EUR', null)

    expect(trackConversion).toHaveBeenCalledTimes(1)
    expect(trackConversion).toHaveBeenCalledWith('Sell_Success', {
      conversionValues: expect.objectContaining({
        conversionType: 'sell',
        destFiatAmount: '950.25',
        destFiatCurrencyCode: 'iso:EUR',
        fiatProviderId: 'bity',
        orderId: ORDER_ID,
        sourceAmount: expect.objectContaining({ nativeAmount: '1000000' })
      })
    })
  })

  it('logs nothing when the send fails', async () => {
    const { showUi, trackConversion } = makeFakeUi(async () => {
      throw new Error('send failed')
    })
    await expect(
      completeSellOrder(order, wallet, showUi, 'iso:EUR', null)
    ).rejects.toThrow('send failed')
    expect(trackConversion).not.toHaveBeenCalled()
  })
})

describe('Bity provider', () => {
  const assetQuery = {
    direction: 'sell' as const,
    paymentTypes: ['sepa' as const],
    regionCode: { countryCode: 'DE' }
  }
  const makeProvider = async (): Promise<FiatProvider> =>
    await bityProvider.makeProvider({
      deviceId: 'device-id',
      apiKeys: { clientId: 'client-id' },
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

  const originalFetch = global.fetch
  afterEach(() => {
    global.fetch = originalFetch
  })

  it('supports no crypto while the currency list is unreachable', async () => {
    global.fetch = (async () => {
      throw new Error('offline')
    }) as unknown as typeof fetch
    const logged = jest.spyOn(console, 'warn').mockImplementation(() => {})
    const provider = await makeProvider()
    const assets = await provider.getSupportedAssets(assetQuery)
    expect(assets.crypto).toEqual({})
    expect(logged).toHaveBeenCalledWith(
      'Bity getSupportedAssets fetch error:',
      new Error('offline')
    )
    logged.mockRestore()
  })

  it('logs the status when Bity refuses the currency list', async () => {
    global.fetch = (async () => ({
      ok: false,
      status: 503
    })) as unknown as typeof fetch
    const logged = jest.spyOn(console, 'warn').mockImplementation(() => {})
    const provider = await makeProvider()
    const assets = await provider.getSupportedAssets(assetQuery)
    expect(assets.crypto).toEqual({})
    expect(logged).toHaveBeenCalledWith(
      'Bity getSupportedAssets response error: 503'
    )
    logged.mockRestore()
  })

  interface FakeReply {
    status: number
    body?: unknown
    headers?: Headers
  }

  /** Serves the replies a sell needs, except for the ones a test overrides. */
  const fakeBity = (
    overrides: Partial<
      Record<
        'creation' | 'estimate' | 'order' | 'signature' | 'signedOrder',
        FakeReply
      >
    > = {}
  ): void => {
    const {
      creation = {
        status: 201,
        headers: new Headers({ Location: `/v2/orders/${ORDER_ID}` })
      },
      estimate = {
        status: 200,
        body: { input: order.input, output: order.output }
      },
      order: openedOrder = { status: 200, body: order },
      signature = { status: 204 },
      signedOrder = { status: 200, body: order }
    } = overrides
    let isSigned = false

    const getReply = (url: string, method?: string): FakeReply => {
      if (url.endsWith('/v2/currencies')) {
        const currencies = [
          { tags: ['fiat'], code: 'EUR', max_digits_in_decimal_part: 2 },
          { tags: ['crypto'], code: 'BTC', max_digits_in_decimal_part: 8 }
        ]
        return { status: 200, body: { currencies } }
      }
      if (url.endsWith('/v2/orders/estimate')) return estimate
      if (url.endsWith('/signature')) {
        isSigned = true
        return signature
      }
      if (method === 'POST') return creation
      return isSigned ? signedOrder : openedOrder
    }

    global.fetch = (async (url: string, init?: RequestInit) => {
      const { body, headers, status } = getReply(url, init?.method)
      return {
        headers,
        ok: status >= 200 && status < 300,
        status,
        json: async () => body,
        text: async () =>
          typeof body === 'string' ? body : JSON.stringify(body)
      }
    }) as unknown as typeof fetch
  }

  const getQuote = async (): Promise<FiatProviderQuote> => {
    const provider = await makeProvider()
    await provider.getSupportedAssets(assetQuery)
    return await provider.getQuote({
      // eslint-disable-next-line @typescript-eslint/consistent-type-assertions
      pluginUtils: {} as FiatPluginUtils,
      wallet,
      pluginId: 'bitcoin',
      tokenId: null,
      displayCurrencyCode: 'BTC',
      exchangeAmount: '0.01',
      fiatCurrencyCode: 'iso:EUR',
      amountType: 'crypto',
      ...assetQuery
    })
  }

  const sell = async (): Promise<{
    send: jest.Mock
    showError: jest.Mock
    signMessage: jest.Mock
    trackConversion: jest.Mock
  }> => {
    const quote = await getQuote()
    const send = jest.fn(async () => {})
    const showError = jest.fn(async () => {})
    const signMessage = jest.fn(async () => 'signature')
    const trackConversion = jest.fn()
    const showUi = {
      sepaForm: async (params: FiatPluginSepaFormParams) => {
        await params.onDone({ name: 'A', iban: 'B', swift: 'C' })
      },
      addressForm: async (params: FiatPluginAddressFormParams) => {
        await params.onSubmit({
          address: '1 Main',
          address2: undefined,
          city: 'Berlin',
          country: 'DE',
          state: 'BE',
          postalCode: '10115'
        })
      },
      send,
      showError,
      exitScene: async () => {},
      trackConversion
    } as unknown as FiatPluginUi
    const coreWallet = {
      ...wallet,
      getAddresses: async () => [
        { addressType: 'segwitAddress', publicAddress: 'bc1qsegwit' },
        { addressType: 'publicAddress', publicAddress: '3sender' }
      ],
      signMessage
    } as unknown as EdgeCurrencyWallet
    await quote.approveQuote({ showUi, coreWallet })
    return { send, showError, signMessage, trackConversion }
  }

  const unsignedOrder = {
    ...order,
    message_to_sign: {
      body: 'message',
      signature_submission_url: `/v2/orders/${ORDER_ID}/signature`
    }
  }

  it('logs the approved order after the seller fills in the forms', async () => {
    fakeBity()
    const { trackConversion } = await sell()
    expect(trackConversion).toHaveBeenCalledTimes(1)
    expect(trackConversion).toHaveBeenCalledWith('Sell_Success', {
      conversionValues: expect.objectContaining({ orderId: ORDER_ID })
    })
  })

  it('signs the order with the address the order names', async () => {
    fakeBity({ order: { status: 200, body: unsignedOrder } })
    const { send, signMessage } = await sell()
    expect(signMessage).toHaveBeenCalledWith('message', {
      otherParams: { publicAddress: '3sender' }
    })
    expect(send).toHaveBeenCalledTimes(1)
  })

  it.each([
    [
      'Bity refuses the order',
      { creation: { status: 502, body: '<html>' } },
      'Bity: Unable to open order: 502 <html>'
    ],
    [
      'the new order is unavailable',
      { order: { status: 503, body: 'busy' } },
      `Bity: Unable to confirm order /v2/orders/${ORDER_ID}: 503 busy`
    ],
    [
      'Bity rejects the signature',
      { signature: { status: 500, body: 'no' } },
      `Bity: Unable to sign order ${ORDER_ID}: 500 no`
    ],
    [
      'the signed order is unavailable',
      { signedOrder: { status: 502, body: 'down' } },
      `Bity: Unable to fetch signed order ${ORDER_ID}: 502 down`
    ]
  ])('sends nothing when %s', async (_name, failure, message) => {
    const logged = jest.spyOn(console, 'error').mockImplementation(() => {})
    fakeBity({ order: { status: 200, body: unsignedOrder }, ...failure })
    const { send, showError, trackConversion } = await sell()
    expect(showError).toHaveBeenCalledTimes(1)
    expect(showError).toHaveBeenCalledWith(
      lstrings.fiat_plugin_sell_failed_try_again
    )
    expect(logged).toHaveBeenCalledWith(
      'Bity order error: ',
      new Error(message)
    )
    logged.mockRestore()
    expect(send).not.toHaveBeenCalled()
    expect(trackConversion).not.toHaveBeenCalled()
  })

  it('asks for more verification when the order exceeds the quota', async () => {
    const errors = [{ code: 'exceeds_quota', message: 'Over quota' }]
    fakeBity({ creation: { status: 400, body: { errors } } })
    const { send, showError } = await sell()
    expect(showError).toHaveBeenCalledTimes(1)
    expect(showError).toHaveBeenCalledWith(
      sprintf(lstrings.error_kyc_required_s, 'Over quota')
    )
    expect(send).not.toHaveBeenCalled()
  })

  it.each([
    [
      'a Bity error',
      { errors: [{ code: 'bad_pair', message: 'Unsupported pair' }] },
      '400 Unsupported pair'
    ],
    ['a body that is not JSON', '<html>', '400 <html>']
  ])('reports why a quote failed for %s', async (_name, body, message) => {
    fakeBity({ estimate: { status: 400, body } })
    await expect(getQuote()).rejects.toThrow(message)
  })

  it('reports an amount over the Bity limit', async () => {
    const errors = [{ code: 'amount_too_large', message: 'Too large' }]
    fakeBity({ estimate: { status: 400, body: { errors } } })
    await expect(getQuote()).rejects.toMatchObject({
      quoteError: { errorType: 'overLimit' }
    })
  })
})
