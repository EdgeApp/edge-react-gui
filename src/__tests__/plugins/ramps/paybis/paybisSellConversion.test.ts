import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest
} from '@jest/globals'
import type { EdgeCurrencyWallet } from 'edge-core-js'

import { RETURN_URL_PAYMENT } from '../../../../plugins/gui/providers/common'
import { paybisRampPlugin } from '../../../../plugins/ramps/paybis/paybisRampPlugin'
import type { RampPluginConfig } from '../../../../plugins/ramps/rampPluginTypes'

let mockOnError = (_error: unknown): void => {}
jest.mock('../../../../components/services/AirshipInstance', () => ({
  showError: (error: unknown) => {
    mockOnError(error)
  },
  showToast: jest.fn(),
  showToastSpinner: async (_message: string, promise: Promise<unknown>) =>
    await promise
}))
jest.mock('../../../../components/services/PermissionsManager', () => ({
  requestPermissionOnSettings: async () => false
}))
jest.mock('../../../../util/crypto', () => ({
  sha512HashAndSign: () => 'signature'
}))

const PAYOUT_METHOD = 'method-id-credit-card-out'
const btc = { amount: '0.01', currencyCode: 'BTC' }
const usd = { amount: '900', currencyCode: 'USD' }

const fakePaybisApi = (url: string): unknown => {
  const { pathname } = new URL(url)
  if (pathname.endsWith('/sell-crypto')) {
    return {
      data: [
        { name: PAYOUT_METHOD, pairs: [{ fromAssetId: 'BTC', to: ['USD'] }] }
      ]
    }
  }
  if (pathname.endsWith('/status')) return { hasTransactions: true }
  if (pathname.endsWith('/quote')) {
    return {
      id: 'quote-id',
      currencyCodeFrom: 'BTC',
      currencyCodeTo: 'USD',
      requestedAmount: btc,
      requestedAmountType: 'from',
      payoutMethods: [
        {
          id: PAYOUT_METHOD,
          amountFrom: btc,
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
      assetId: 'BTC',
      blockchain: 'bitcoin',
      network: 'mainnet',
      depositAddress: 'deposit-address',
      ...btc
    }
  }
  return { requestId: 'request-id' }
}

describe('Paybis sell', () => {
  const originalFetch = global.fetch
  const originalRequestAnimationFrame = global.requestAnimationFrame
  beforeEach(() => {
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

  it('logs Paybis as the provider, not the chain of the sold asset', async () => {
    global.fetch = (async (url: string) => ({
      ok: true,
      json: async () => fakePaybisApi(url)
    })) as unknown as typeof fetch

    let onUrlChange: ((url: string) => void) | undefined
    let onLogged = (): void => {}
    const logged = new Promise<void>((resolve, reject) => {
      onLogged = resolve
      mockOnError = reject
    })
    const onLogEvent = jest.fn((_event: string, _values: unknown) => {
      onLogged()
    })
    const navigation = {
      pop: () => {},
      navigate: (scene: string, params: any) => {
        if (scene === 'guiPluginWebView') onUrlChange = params.onUrlChange
        else params.onDone(null, { txid: 'txid' })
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
      currencyConfig: { currencyInfo, allTokens: {} },
      getReceiveAddress: async () => ({ publicAddress: 'address' })
    } as unknown as EdgeCurrencyWallet

    const plugin = paybisRampPlugin({
      initOptions: { apiKey: 'key', privateKeyB64: 'dGVzdA==' },
      store: { getItem: async () => 'user-id' },
      navigation,
      onLogEvent
    } as unknown as RampPluginConfig)
    const [quote] = await plugin.fetchQuotes({
      wallet,
      tokenId: null,
      displayCurrencyCode: 'BTC',
      amountQuery: { exchangeAmount: '0.01' },
      fiatCurrencyCode: 'iso:USD',
      amountType: 'crypto',
      direction: 'sell',
      regionCode: { countryCode: 'US', stateProvinceCode: 'CA' }
    })
    await quote.approveQuote({ coreWallet: wallet })
    onUrlChange?.(RETURN_URL_PAYMENT)
    await logged

    expect(onLogEvent).toHaveBeenCalledTimes(1)
    expect(onLogEvent).toHaveBeenCalledWith('Sell_Success', {
      conversionValues: expect.objectContaining({
        fiatProviderId: 'paybis',
        orderId: 'request-id'
      })
    })
  })
})
