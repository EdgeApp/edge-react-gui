import { beforeEach, describe, expect, it, jest } from '@jest/globals'
import type { EdgeCurrencyConfig } from 'edge-core-js'

import { CryptoAmount } from '../../util/CryptoAmount'
import { fetchReferral } from '../../util/network'
import { logEvent, type SwapConversionValues } from '../../util/tracking'

jest.mock('../../experimentConfig', () => ({
  getExperimentConfig: async () => ({})
}))
jest.mock('../../actions/FirstOpenActions', () => ({
  getFirstOpenInfo: async () => ({
    isFirstOpen: 'false',
    deviceId: 'device',
    firstOpenEpoch: 0
  })
}))
jest.mock('../../util/network', () => ({
  fetchReferral: jest.fn(async () => ({ ok: true }))
}))

const mockFetchReferral = fetchReferral as jest.MockedFunction<
  typeof fetchReferral
>

// The referral server rejects an event body over this many characters:
const MAX_EVENT_CHARS = 1024

/** A chain with one token, as much of a config as CryptoAmount reads. */
const makeConfig = (
  pluginId: string,
  currencyCode: string,
  token: { tokenId: string; currencyCode: string; multiplier: string }
): EdgeCurrencyConfig => {
  const tokenInfo = {
    currencyCode: token.currencyCode,
    denominations: [{ name: token.currencyCode, multiplier: token.multiplier }]
  }
  const config = {
    currencyInfo: {
      pluginId,
      currencyCode,
      denominations: [{ name: currencyCode, multiplier: '100000000' }]
    },
    allTokens: { [token.tokenId]: tokenInfo },
    builtinTokens: { [token.tokenId]: tokenInfo }
  }
  // CryptoAmount reads only these fields:
  return config as unknown as EdgeCurrencyConfig
}

const bitcoin = makeConfig('bitcoin', 'BTC', {
  tokenId: 'none',
  currencyCode: 'NONE',
  multiplier: '1'
})
const ethereum = makeConfig('ethereum', 'ETH', {
  tokenId: 'usdc',
  currencyCode: 'USDC',
  multiplier: '1000000'
})

const exchangeRates = {
  crypto: {
    bitcoin: { '': { 'iso:USD': { current: 100000 } } },
    ethereum: { usdc: { 'iso:USD': { current: 1 } } }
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
const logSwap = (conversionValues: SwapConversionValues): void => {
  const state = {
    linkPromo: null,
    exchangeRates,
    deviceReferral: { installerId: undefined, currencyCodes: undefined },
    account: {
      accountReferral: {
        activePromotions: [],
        installerId: undefined,
        creationDate: undefined,
        currencyCodes: undefined,
        accountAppleAdsAttribution: undefined
      }
    },
    core: { account: { created: undefined } }
  }
  logEvent('Exchange_Shift_Success', { conversionValues })(
    (() => undefined) as any,
    (() => state) as any
  )
}

/** The event body `logEvent` posted to the util server, once it has. */
const sentBody = async (): Promise<string> => {
  for (let i = 0; i < 50; i++) await Promise.resolve()
  expect(mockFetchReferral).toHaveBeenCalledTimes(1)
  const [, init] = mockFetchReferral.mock.calls[0]
  const body = init?.body
  if (typeof body !== 'string') throw new Error('expected a string body')
  return body
}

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

  it('keeps a flagged event within the referral server size limit', async () => {
    logSwap(makeSwap('99', true))
    const plain = await sentBody()
    mockFetchReferral.mockClear()
    logSwap(makeSwap('99', false))
    const flagged = await sentBody()

    expect(flagged.length).toBeLessThan(MAX_EVENT_CHARS)
    expect(flagged.length).toBeLessThanOrEqual(plain.length + 30)
  })
})
