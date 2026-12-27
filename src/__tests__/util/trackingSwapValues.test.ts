import { beforeEach, describe, expect, it, jest } from '@jest/globals'
import type { EdgeToken } from 'edge-core-js'

import type { GuiExchangeRates } from '../../actions/ExchangeRateActions'
import { getFirstOpenInfo } from '../../actions/FirstOpenActions'
import { CryptoAmount } from '../../util/CryptoAmount'
import { btcCurrencyInfo } from '../../util/fake/fakeBtcInfo'
import { makeFakeCurrencyConfig } from '../../util/fake/fakeCurrencyConfig'
import { ethCurrencyInfo } from '../../util/fake/fakeEthInfo'
import {
  type FakeTrackingState,
  flushMicrotasks,
  makeFakeTrackingState,
  readSentEvent
} from '../../util/fake/fakeTrackingState'
import { fetchReferral } from '../../util/network'
import { logEvent, type SwapConversionValues } from '../../util/tracking'

jest.mock('../../experimentConfig', () => ({
  getExperimentConfig: async () => ({})
}))
jest.mock('../../actions/FirstOpenActions', () => ({
  getFirstOpenInfo: jest.fn(async () => ({
    isFirstOpen: 'false',
    deviceId: '0b7a3c52-5a0e-4a7e-9a43-8f3f1f1f2c11',
    firstOpenEpoch: 1798329600123
  }))
}))
jest.mock('../../util/network', () => ({
  fetchReferral: jest.fn(async () => ({ ok: true }))
}))

const mockFetchReferral = fetchReferral as jest.MockedFunction<
  typeof fetchReferral
>

// The referral server rejects an event over this many characters, counted
// after it adds its own fields:
const MAX_EVENT_CHARS = 1024

/** The fields the referral server adds, at lengths a real request has. */
const serverFields = {
  ip: '2001:0db8:85a3:0000:0000:8a2e:0370:7334',
  city: 'San Francisco',
  country: 'United States',
  date: '2026-12-27T00:00:00.000Z',
  userAgent: 'Edge/26122701 CFNetwork/3826.600.41 Darwin/27.3.0',
  deviceType: 'android',
  isMobile: true,
  timestamp: 1798329600.123
}

const bitcoin = makeFakeCurrencyConfig(btcCurrencyInfo)
const usdc: EdgeToken = {
  currencyCode: 'USDC',
  displayName: 'USD Coin',
  denominations: [{ name: 'USDC', multiplier: '1000000' }],
  networkLocation: undefined
}
const ethereum = makeFakeCurrencyConfig(ethCurrencyInfo, { usdc })

/** A dollar rate, with the history fields left at zero. */
const makeUsdRate = (current: number): GuiExchangeRates['fiat'][string] => ({
  'iso:USD': { current, yesterday: 0, yesterdayTimestamp: 0, expiration: 0 }
})

const exchangeRates: GuiExchangeRates = {
  crypto: {
    bitcoin: { '': makeUsdRate(100000) },
    ethereum: { usdc: makeUsdRate(1) }
  },
  fiat: {}
}

/** A 0.001 BTC to USDC swap, with the USDC amount and asset kind given. */
const makeSwap = (
  usdcAmount: string,
  isBuiltInAsset: boolean
): SwapConversionValues => ({
  conversionType: 'swap',
  isBuiltInAsset,
  sourceAmount: new CryptoAmount({
    currencyConfig: bitcoin,
    tokenId: null,
    exchangeAmount: '0.001'
  }),
  destAmount: new CryptoAmount({
    currencyConfig: ethereum,
    tokenId: 'usdc',
    exchangeAmount: usdcAmount
  }),
  orderId: 'order-1',
  swapProviderId: 'houdini',
  swapMode: 'swap'
})

/** Logs an Exchange_Shift_Success the way the swap scenes do. */
const logSwap = (
  conversionValues: SwapConversionValues,
  overrides: Partial<FakeTrackingState> = {}
): void => {
  const state = makeFakeTrackingState({ exchangeRates, ...overrides })
  logEvent('Exchange_Shift_Success', { conversionValues })(
    (() => undefined) as any,
    (() => state) as any
  )
}

/** The event body `logEvent` posted to the util server, once it has. */
const sentBody = async (): Promise<string> =>
  await readSentEvent(mockFetchReferral)

describe('logEvent swap dollar values', () => {
  beforeEach(() => {
    mockFetchReferral.mockClear()
  })

  it('logs both sides of a normal swap', async () => {
    logSwap(makeSwap('99', true))
    const body = JSON.parse(await sentBody())

    expect(body.sourceDollarValue).toBe(100)
    expect(body.destDollarValue).toBe(99)
    expect(body.dollarValueUnknown).toBe(undefined)
  })

  it('zeroes both sides when they are more than 10x apart', async () => {
    logSwap(makeSwap('99000000000000', true))
    const body = JSON.parse(await sentBody())

    expect(body.sourceDollarValue).toBe(0)
    expect(body.destDollarValue).toBe(0)
    expect(body.dollarValueUnknown).toBe('ratio')
    expect(body.destCryptoAmount).toBe(99000000000000)
  })

  it('zeroes both sides of a user-added token swap', async () => {
    logSwap(makeSwap('99', false))
    const body = JSON.parse(await sentBody())

    expect(body.sourceDollarValue).toBe(0)
    expect(body.destDollarValue).toBe(0)
    expect(body.dollarValueUnknown).toBe('token')
  })

  it('zeroes both sides when one is worth less than a cent', async () => {
    logSwap(makeSwap('0.004', true))
    const body = JSON.parse(await sentBody())

    expect(body.sourceDollarValue).toBe(0)
    expect(body.destDollarValue).toBe(0)
    expect(body.dollarValueUnknown).toBe('ratio')
  })

  // Both kinds of attribution at once already exceed the limit without a flag,
  // so each is checked alone:
  const appleAds = { campaignId: 1234567890, keywordId: 1234567890 }
  const affiliate = {
    installerId: 'long-affiliate-name',
    currencyCodes: ['BTC', 'ETH']
  }
  const cases: Array<[string, Partial<FakeTrackingState>]> = [
    [
      'an affiliate user',
      {
        deviceReferral: affiliate,
        account: {
          accountReferral: {
            ...affiliate,
            activePromotions: ['winter-promo-2026'],
            creationDate: new Date('2026-01-15T00:00:00Z')
          }
        }
      }
    ],
    [
      'an Apple Ads user',
      {
        account: {
          accountReferral: {
            accountAppleAdsAttribution: appleAds,
            activePromotions: ['winter-promo-2026']
          }
        }
      }
    ]
  ]
  it.each(cases)(
    'keeps a flagged event of %s within the referral server size limit',
    async (name, overrides) => {
      if (overrides.deviceReferral == null) {
        jest.mocked(getFirstOpenInfo).mockResolvedValueOnce({
          isFirstOpen: 'false',
          deviceId: '0b7a3c52-5a0e-4a7e-9a43-8f3f1f1f2c11',
          firstOpenEpoch: 1798329600123,
          appleAdsAttribution: appleAds
        })
      }
      logSwap(
        {
          ...makeSwap('99', false),
          orderId: '7f0c1f0e-6f0c-4a53-9d0a-3c1de7a0b111',
          swapMode: 'stealthSwapSend'
        },
        {
          ...overrides,
          core: { account: { created: new Date('2020-01-15T00:00:00Z') } }
        }
      )
      const flagged = JSON.parse(await sentBody())

      expect(flagged.dollarValueUnknown).toBe('token')
      const stored = JSON.stringify({ ...serverFields, ...flagged })
      expect(stored.length).toBeLessThanOrEqual(MAX_EVENT_CHARS)
    }
  )
})

describe('logEvent when the util server refuses an event', () => {
  it('logs only the start of a long error reply', async () => {
    mockFetchReferral.mockClear()
    mockFetchReferral.mockResolvedValueOnce(
      new Response('x'.repeat(5000), { status: 500 })
    )
    jest.mocked(console.warn).mockClear()

    logSwap(makeSwap('99', true))
    await sentBody()
    const { calls } = jest.mocked(console.warn).mock
    // The reply is read after the event is sent:
    await flushMicrotasks()

    const [message] = calls[0]
    expect(String(message)).toContain('logToUtilServer:fetch')
    expect(String(message).length).toBeLessThan(300)
  })
})
