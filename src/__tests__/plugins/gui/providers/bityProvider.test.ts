import { afterEach, describe, expect, it, jest } from '@jest/globals'
import type { EdgeCurrencyWallet } from 'edge-core-js'

import type {
  FiatPluginUi,
  FiatPluginUtils
} from '../../../../plugins/gui/fiatPluginTypes'
import type { FiatProvider } from '../../../../plugins/gui/fiatProviderTypes'
import {
  bityProvider,
  completeSellOrder
} from '../../../../plugins/gui/providers/bityProvider'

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

const currencyInfo = {
  pluginId: 'bitcoin',
  currencyCode: 'BTC',
  denominations: [{ name: 'BTC', multiplier: '100000000' }]
}
const wallet = {
  id: 'wallet-id',
  currencyInfo,
  currencyConfig: { currencyInfo, allTokens: {} }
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
    const provider = await makeProvider()
    const assets = await provider.getSupportedAssets(assetQuery)
    expect(assets.crypto).toEqual({})
  })

  it('logs the approved order after the seller fills in the forms', async () => {
    global.fetch = (async (url: string, init?: RequestInit) => {
      if (url.endsWith('/v2/currencies')) {
        return {
          ok: true,
          json: async () => ({
            currencies: [
              { tags: ['fiat'], code: 'EUR', max_digits_in_decimal_part: 2 },
              { tags: ['crypto'], code: 'BTC', max_digits_in_decimal_part: 8 }
            ]
          })
        }
      }
      if (url.endsWith('/v2/orders/estimate')) {
        const { input, output } = order
        return { ok: true, json: async () => ({ input, output }) }
      }
      if (init?.method === 'POST') {
        const headers = new Headers({ Location: `/v2/orders/${ORDER_ID}` })
        return { status: 201, headers }
      }
      return { status: 200, json: async () => order }
    }) as unknown as typeof fetch

    const provider = await makeProvider()
    await provider.getSupportedAssets(assetQuery)

    const quote = await provider.getQuote({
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

    const trackConversion = jest.fn()
    const showUi = {
      sepaForm: async (params: any) => {
        await params.onDone({ name: 'A', iban: 'B', swift: 'C' })
      },
      addressForm: async (params: any) => {
        await params.onSubmit({
          address: '1 Main',
          city: 'Berlin',
          country: 'DE',
          state: 'BE',
          postalCode: '10115'
        })
      },
      send: async () => {},
      exitScene: async () => {},
      trackConversion
    } as unknown as FiatPluginUi
    const coreWallet = {
      ...wallet,
      getAddresses: async () => [
        { addressType: 'publicAddress', publicAddress: 'bc1qsender' }
      ]
    } as unknown as EdgeCurrencyWallet
    await quote.approveQuote({ showUi, coreWallet })

    expect(trackConversion).toHaveBeenCalledTimes(1)
    expect(trackConversion).toHaveBeenCalledWith('Sell_Success', {
      conversionValues: expect.objectContaining({ orderId: ORDER_ID })
    })
  })
})
