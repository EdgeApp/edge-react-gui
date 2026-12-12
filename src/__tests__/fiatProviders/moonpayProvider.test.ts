import { describe, expect, it, jest } from '@jest/globals'

import type { FiatProviderFactoryParams } from '../../plugins/gui/fiatProviderTypes'
import { moonpayProvider } from '../../plugins/gui/providers/moonpayProvider'

const POLYGON_NATIVE_CONTRACT = '0x0000000000000000000000000000000000001010'

jest.mock('../../components/services/AirshipInstance', () => ({
  ...jest.requireActual<object>('../../components/services/AirshipInstance'),
  showError: jest.fn()
}))

const jsonResponse = (body: unknown): Response =>
  ({ ok: true, json: async () => body } as unknown as Response)

global.fetch = (async (url: string): Promise<Response> => {
  const { pathname } = new URL(url)
  if (pathname === '/v3/currencies') {
    return jsonResponse([
      {
        type: 'crypto',
        code: 'matic_polygon',
        name: 'Polygon',
        maxAmount: null,
        minAmount: null,
        maxBuyAmount: null,
        minBuyAmount: null,
        metadata: {
          contractAddress: POLYGON_NATIVE_CONTRACT,
          networkCode: 'polygon'
        },
        isSellSupported: true,
        isSupportedInUS: true
      },
      {
        type: 'fiat',
        code: 'usd',
        name: 'US Dollar',
        maxAmount: 20000,
        minAmount: 20,
        maxBuyAmount: 20000,
        minBuyAmount: 20
      }
    ])
  }
  if (pathname === '/v3/countries') {
    return jsonResponse([
      {
        alpha2: 'US',
        isAllowed: true,
        isBuyAllowed: true,
        isSellAllowed: true,
        states: [
          {
            code: 'CA',
            isAllowed: true,
            isBuyAllowed: true,
            isSellAllowed: true
          }
        ]
      }
    ])
  }
  throw new Error(`Unexpected fetch ${url}`)
}) as typeof global.fetch

describe('moonpayProvider Polygon', () => {
  it('lists matic_polygon as native Polygon', async () => {
    const getTokenIdFromContract = jest.fn(() => undefined)
    const params: FiatProviderFactoryParams = {
      deviceId: 'test-device',
      apiKeys: 'test-api-key',
      getTokenId: () => null,
      getTokenIdFromContract,
      io: {
        makeUuid: async () => 'test-uuid',
        store: {
          deleteItem: async () => {},
          listItemIds: async () => [],
          getItem: async () => '',
          setItem: async () => {}
        }
      }
    }
    const provider = await moonpayProvider.makeProvider(params)

    const assetMap = await provider.getSupportedAssets({
      direction: 'buy',
      paymentTypes: ['credit'],
      regionCode: { countryCode: 'US', stateProvinceCode: 'CA' }
    })

    expect(assetMap.crypto.polygon).toEqual([
      {
        tokenId: null,
        otherInfo: expect.objectContaining({ code: 'matic_polygon' })
      }
    ])
    expect(getTokenIdFromContract).not.toHaveBeenCalled()
  })
})
