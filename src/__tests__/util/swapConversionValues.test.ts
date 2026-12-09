import { describe, expect, it } from '@jest/globals'
import type {
  EdgeCurrencyConfig,
  EdgeSwapQuote,
  EdgeTokenId
} from 'edge-core-js'

import {
  getSendSwapMode,
  makeSwapAttemptValues,
  makeSwapConversionValues,
  makeSwapFailedValues
} from '../../util/swapConversionValues'

/**
 * Only `builtinTokens` is read before a CryptoAmount is asked for a display
 * value, so the rest of the config is left out.
 */
const makeConfig = (builtinTokenIds: string[]): EdgeCurrencyConfig => {
  const builtinTokens = Object.fromEntries(
    builtinTokenIds.map(tokenId => [tokenId, {}])
  )
  // The helper reads one field, so a full config would only add noise:
  return { builtinTokens } as unknown as EdgeCurrencyConfig
}

const makeQuote = (
  fromTokenId: EdgeTokenId,
  toTokenId: EdgeTokenId
): EdgeSwapQuote => {
  const fromConfig = makeConfig(['usdc'])
  const toConfig = makeConfig([])
  // Same as the config: only the wallets' config and plugin id are read.
  const request = {
    fromWallet: {
      currencyConfig: fromConfig,
      currencyInfo: { pluginId: 'bitcoin' }
    },
    fromTokenId,
    toWallet: {
      currencyConfig: toConfig,
      currencyInfo: { pluginId: 'ethereum' }
    },
    toTokenId
  } as unknown as EdgeSwapQuote['request']
  return {
    swapInfo: { pluginId: 'houdini', displayName: '', supportEmail: '' },
    request,
    isEstimate: false,
    fromNativeAmount: '1000',
    toNativeAmount: '2000',
    networkFee: { currencyCode: 'BTC', nativeAmount: '1', tokenId: null },
    pluginId: 'houdini',
    approve: async () => {
      throw new Error('unreachable')
    },
    close: async () => {}
  }
}

describe('makeSwapConversionValues', () => {
  it('carries the quoted amounts, provider and order id', () => {
    const quote = makeQuote('usdc', null)
    const values = makeSwapConversionValues(quote, 'order-1', 'stealthSwap')

    expect(values.conversionType).toBe('swap')
    expect(values.sourceAmount.nativeAmount).toBe('1000')
    expect(values.sourceAmount.tokenId).toBe('usdc')
    expect(values.sourceAmount.currencyConfig).toBe(
      quote.request.fromWallet.currencyConfig
    )
    expect(values.destAmount.nativeAmount).toBe('2000')
    expect(values.destAmount.tokenId).toBe(null)
    expect(values.destAmount.currencyConfig).toBe(
      quote.request.toWallet.currencyConfig
    )
    expect(values.orderId).toBe('order-1')
    expect(values.swapProviderId).toBe('houdini')
    expect(values.isBuiltInAsset).toBe(true)
    expect(values.swapMode).toBe('stealthSwap')
  })

  it('flags a swap that touches a custom token', () => {
    const values = makeSwapConversionValues(
      makeQuote(null, 'custom'),
      undefined,
      'swap'
    )
    expect(values.isBuiltInAsset).toBe(false)
    expect(values.orderId).toBeUndefined()
  })
})

describe('getSendSwapMode', () => {
  /** Only the plugin ids, token ids and privacy are read. */
  const makeRequest = (
    toPluginId: string,
    toTokenId: EdgeTokenId,
    privacy?: 'required'
  ): EdgeSwapQuote['request'] =>
    ({
      fromWallet: { currencyInfo: { pluginId: 'bitcoin' } },
      fromTokenId: null,
      toWallet: { currencyInfo: { pluginId: toPluginId } },
      toTokenId,
      privacy
    } as unknown as EdgeSwapQuote['request'])

  it('names a transparent order Swap & Send', () => {
    expect(getSendSwapMode(makeRequest('ethereum', null))).toBe('swapSend')
  })

  it('names a private cross-asset order Stealth Swap & Send', () => {
    expect(getSendSwapMode(makeRequest('ethereum', null, 'required'))).toBe(
      'stealthSwapSend'
    )
    // Same chain, different asset:
    expect(getSendSwapMode(makeRequest('bitcoin', 'token', 'required'))).toBe(
      'stealthSwapSend'
    )
  })

  it('names a private same-asset order Stealth Send', () => {
    expect(getSendSwapMode(makeRequest('bitcoin', null, 'required'))).toBe(
      'stealthSend'
    )
  })
})

describe('makeSwapAttemptValues', () => {
  it('names the provider, both assets and the flow', () => {
    expect(
      makeSwapAttemptValues(makeQuote('usdc', null), 'stealthSwapSend')
    ).toEqual({
      swapProviderId: 'houdini',
      sourcePluginId: 'bitcoin',
      sourceTokenId: 'usdc',
      destPluginId: 'ethereum',
      destTokenId: null,
      swapMode: 'stealthSwapSend'
    })
  })
})

describe('makeSwapFailedValues', () => {
  it('adds the error and its category to the attempt values', () => {
    const quote = makeQuote(null, null)
    const values = makeSwapFailedValues(
      quote,
      'swap',
      new Error('Insufficient funds')
    )
    expect(values).toEqual({
      ...makeSwapAttemptValues(quote, 'swap'),
      error: 'Error: Insufficient funds',
      errorCategory: 'insufficient_funds'
    })
  })

  it('names an expired quote when the error gives no cause', () => {
    const quote = {
      ...makeQuote(null, null),
      expirationDate: new Date(Date.now() - 1000)
    }
    expect(
      makeSwapFailedValues(quote, 'swapSend', new Error('Nope')).errorCategory
    ).toBe('quote_expired')
  })

  it('cuts every recipient string out of the error', () => {
    const values = makeSwapFailedValues(
      makeQuote(null, null),
      'stealthSend',
      new Error('Cannot pay alice@edge at 0xabc, or 0xabc via alice'),
      ['alice', '0xabc', '', 'alice@edge']
    )
    expect(values.error).toBe(
      'Error: Cannot pay [recipient] at [recipient], or [recipient] via [recipient]'
    )
  })

  it('cuts recipients that come back in a different case', () => {
    const values = makeSwapFailedValues(
      makeQuote(null, null),
      'swapSend',
      new Error('Bad payout 0xAbCdEf to Alice@Edge (a+b)'),
      ['0xabcdef', 'alice@edge', '(A+B)']
    )
    expect(values.error).toBe(
      'Error: Bad payout [recipient] to [recipient] [recipient]'
    )
  })
})
