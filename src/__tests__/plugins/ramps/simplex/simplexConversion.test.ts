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
  FiatPluginUtils,
  LinkHandler
} from '../../../../plugins/gui/fiatPluginTypes'
import { simplexProvider } from '../../../../plugins/gui/providers/simplexProvider'
import { rampDeeplinkManager } from '../../../../plugins/ramps/rampDeeplinkHandler'
import type { RampPluginConfig } from '../../../../plugins/ramps/rampPluginTypes'
import { simplexRampPlugin } from '../../../../plugins/ramps/simplex/simplexRampPlugin'
import { btcCurrencyInfo } from '../../../../util/fake/fakeBtcInfo'
import { makeFakeCurrencyConfig } from '../../../../util/fake/fakeCurrencyConfig'

jest.mock('../../../../components/services/AirshipInstance', () => ({
  showError: jest.fn(),
  showToast: jest.fn()
}))
jest.mock('react-native-safari-view', () => ({
  dismiss: () => {},
  show: async () => {}
}))
jest.mock('../../../../util/attestation', () => ({
  attestedJsonHeaders: async () => ({})
}))
const mockSignedBodies: string[] = []
/** Which signing request fails: the quote signs first, then the approval. */
let mockRejectedSigning: 1 | 2 | undefined
jest.mock('../../../../util/network', () => ({
  infoServerData: {},
  fetchInfo: async (_path: string, opts: { body: string }) => {
    mockSignedBodies.push(opts.body)
    if (mockSignedBodies.length === mockRejectedSigning) {
      return { ok: false, status: 403, text: async () => 'bad attestation' }
    }
    return { ok: true, json: async () => ({ token: 'jwt' }) }
  }
}))

const wallet = {
  id: 'wallet-id',
  currencyInfo: btcCurrencyInfo,
  currencyConfig: makeFakeCurrencyConfig(btcCurrencyInfo),
  getAddresses: async () => [
    { addressType: 'segwitAddress', publicAddress: 'bc1qsegwit' },
    { addressType: 'publicAddress', publicAddress: '3public' }
  ]
} as unknown as EdgeCurrencyWallet

const store = {
  deleteItem: async () => {},
  listItemIds: async () => [],
  getItem: async () => 'user-id',
  setItem: async () => {}
}

const fakeSimplexApi = async (url: string): Promise<unknown> => {
  if (url.includes('supported_fiat_currencies')) {
    return [{ ticker_symbol: 'USD', min_amount: '50', max_amount: '20000' }]
  }
  if (url.includes('supported_countries')) return ['US-CA']
  if (url.includes('/api/quote')) {
    return {
      digital_money: { currency: 'BTC', amount: 0.002 },
      fiat_money: { currency: 'USD', amount: 200 }
    }
  }
  throw new Error(`Unexpected fetch ${url}`)
}

/** Replaces the quote reply, status included. */
let failedQuote: { status: number; text: string } | undefined

const originalFetch = global.fetch
beforeEach(() => {
  mockSignedBodies.length = 0
  mockRejectedSigning = undefined
  failedQuote = undefined
  global.fetch = (async (url: string) => {
    if (failedQuote != null && url.includes('/api/quote')) {
      const { status, text } = failedQuote
      return { ok: false, status, text: async () => text }
    }
    const reply = await fakeSimplexApi(url)
    return {
      ok: true,
      status: 200,
      json: async () => reply,
      text: async () => JSON.stringify(reply)
    }
  }) as unknown as typeof fetch
})
afterEach(() => {
  global.fetch = originalFetch
})

const regionCode = { countryCode: 'US', stateProvinceCode: 'CA' }
const returnUri = 'https://return.edge.app/fiatprovider/buy/simplex'

// Simplex appends its own query to the return URL, which already has one:
const malformedQuery = { status: 'success?orderId=order-1' }

describe('Simplex ramp plugin', () => {
  const approveAndReturn = async (
    query: Record<string, string>
  ): Promise<jest.Mock> => {
    const onLogEvent = jest.fn()
    const plugin = simplexRampPlugin({
      initOptions: { publicKey: 'public-key' },
      store,
      navigation: { pop: () => {} },
      onLogEvent
    } as unknown as RampPluginConfig)
    const [quote] = await plugin.fetchQuotes({
      wallet,
      tokenId: null,
      displayCurrencyCode: 'BTC',
      amountQuery: { exchangeAmount: '200' },
      fiatCurrencyCode: 'iso:USD',
      amountType: 'fiat',
      direction: 'buy',
      regionCode
    })
    await quote.approveQuote({ coreWallet: wallet })
    const result = rampDeeplinkManager.handleDeeplink({
      type: 'ramp',
      direction: 'buy',
      providerId: 'simplex',
      path: '',
      query,
      uri: returnUri
    })
    expect(result).toEqual({ success: true })
    return onLogEvent
  }

  it('logs the order id from the return link', async () => {
    const onLogEvent = await approveAndReturn(malformedQuery)
    expect(onLogEvent).toHaveBeenCalledTimes(1)
    expect(onLogEvent).toHaveBeenCalledWith('Buy_Success', {
      conversionValues: expect.objectContaining({
        fiatProviderId: 'simplex',
        orderId: 'order-1'
      })
    })
    expect(JSON.parse(mockSignedBodies[1]).data.crad).toBe('3public')
  })

  it('logs the purchase without an order id when the link has none', async () => {
    const onLogEvent = await approveAndReturn({ status: 'success' })
    expect(onLogEvent).toHaveBeenCalledTimes(1)
    expect(onLogEvent).toHaveBeenCalledWith('Buy_Success', {
      conversionValues: expect.objectContaining({
        fiatProviderId: 'simplex',
        orderId: undefined
      })
    })
  })

  it('logs nothing for a failed purchase', async () => {
    const onLogEvent = await approveAndReturn({
      status: 'failure?orderId=order-1'
    })
    expect(onLogEvent).not.toHaveBeenCalled()
  })

  it.each([
    ['quote', 1 as const],
    ['approval', 2 as const]
  ])('reports why the %s could not be signed', async (_name, signing) => {
    mockRejectedSigning = signing
    await expect(approveAndReturn(malformedQuery)).rejects.toThrow(
      '403 bad attestation'
    )
  })

  it('reports the status and text of a quote it cannot read', async () => {
    failedQuote = { status: 502, text: '<html>' }
    await expect(approveAndReturn(malformedQuery)).rejects.toThrow('502 <html>')
  })

  it('logs nothing for an unknown status', async () => {
    const onLogEvent = await approveAndReturn({})
    expect(onLogEvent).not.toHaveBeenCalled()
  })
})

describe('Simplex fiat provider', () => {
  const approveAndReturn = async (
    query: Record<string, string>
  ): Promise<jest.Mock> => {
    const provider = await simplexProvider.makeProvider({
      deviceId: 'device-id',
      apiKeys: {
        partner: 'edge',
        jwtTokenProvider: 'edge-simplex',
        publicKey: 'public-key'
      },
      getTokenId: () => null,
      getTokenIdFromContract: () => undefined,
      io: { makeUuid: async () => 'uuid', store }
    })
    await provider.getSupportedAssets({
      direction: 'buy',
      regionCode,
      paymentTypes: ['credit']
    })
    const quote = await provider.getQuote({
      // eslint-disable-next-line @typescript-eslint/consistent-type-assertions
      pluginUtils: {} as FiatPluginUtils,
      wallet,
      pluginId: 'bitcoin',
      tokenId: null,
      displayCurrencyCode: 'BTC',
      exchangeAmount: '200',
      fiatCurrencyCode: 'iso:USD',
      amountType: 'fiat',
      direction: 'buy',
      paymentTypes: ['credit'],
      regionCode
    })

    let handler: LinkHandler | undefined
    let onExit = (): void => {}
    const exited = new Promise<void>(resolve => {
      onExit = resolve
    })
    const trackConversion = jest.fn()
    const showUi = {
      trackConversion,
      exitScene: async () => {
        onExit()
      },
      showToast: async () => {},
      openExternalWebView: async (params: { deeplinkHandler: LinkHandler }) => {
        handler = params.deeplinkHandler
      }
    } as unknown as FiatPluginUi
    await quote.approveQuote({ showUi, coreWallet: wallet })
    await handler?.({
      type: 'fiatProvider',
      direction: 'buy',
      providerId: 'simplex',
      path: '',
      query,
      uri: returnUri
    })
    await exited
    return trackConversion
  }

  it('logs the order id from the return link', async () => {
    const trackConversion = await approveAndReturn(malformedQuery)
    expect(trackConversion).toHaveBeenCalledTimes(1)
    expect(trackConversion).toHaveBeenCalledWith('Buy_Success', {
      conversionValues: expect.objectContaining({
        fiatProviderId: 'simplex',
        orderId: 'order-1'
      })
    })
  })

  it('logs the purchase without an order id when the link has none', async () => {
    const trackConversion = await approveAndReturn({ status: 'success' })
    expect(trackConversion).toHaveBeenCalledTimes(1)
    expect(trackConversion).toHaveBeenCalledWith('Buy_Success', {
      conversionValues: expect.objectContaining({
        fiatProviderId: 'simplex',
        orderId: undefined
      })
    })
  })

  it('logs nothing for a failed purchase', async () => {
    const trackConversion = await approveAndReturn({ status: 'failure' })
    expect(trackConversion).not.toHaveBeenCalled()
  })

  it.each([
    ['quote', 1 as const],
    ['approval', 2 as const]
  ])('reports why the %s could not be signed', async (_name, signing) => {
    mockRejectedSigning = signing
    await expect(approveAndReturn(malformedQuery)).rejects.toThrow(
      '403 bad attestation'
    )
  })

  it('reports the status and text of a quote it cannot read', async () => {
    failedQuote = { status: 502, text: '<html>' }
    await expect(approveAndReturn(malformedQuery)).rejects.toThrow('502 <html>')
  })
})
