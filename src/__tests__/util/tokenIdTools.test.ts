import { describe, expect, it } from '@jest/globals'

import { buildCurrencyPlugins } from '../../util/corePluginsTable'
import {
  FAKE_USDC,
  makeSharedCodeConfigs,
  SHARED_CODES
} from '../../util/fake/fakeSharedCodes'
import {
  makeCurrencyCodeTable,
  upgradeCurrencyCodes
} from '../../util/tokenIdTools'

const USDC_TOKENS = {
  abstract: { usdc: FAKE_USDC },
  ethereum: { usdc: FAKE_USDC },
  polygon: { usdc: FAKE_USDC }
}

function makeLookup(
  codes?: Record<string, string[]>
): ReturnType<typeof makeCurrencyCodeTable> {
  return makeCurrencyCodeTable(makeSharedCodeConfigs(codes, USDC_TOKENS))
}

describe('upgradeCurrencyCodes', () => {
  it.each([
    ['BTC-BTC', 'bitcoin'],
    ['ETH-ETH', 'ethereum'],
    ['BNB-BNB', 'binancesmartchain'],
    ['POL-POL', 'polygon'],
    ['FIL-FIL', 'filecoin']
  ])('gives only the chain that %s means', (code, pluginId) => {
    expect(upgradeCurrencyCodes(makeLookup(), [code])).toEqual([
      { pluginId, tokenId: null }
    ])
  })

  it('gives BNB Smart Chain whatever the plugin order', () => {
    const lookup = makeLookup({
      BNB: ['binance', 'binancesmartchain', 'opbnb']
    })
    expect(upgradeCurrencyCodes(lookup, ['BNB-BNB'])).toEqual([
      { pluginId: 'binancesmartchain', tokenId: null }
    ])
  })

  it.each(['ETH-USDC', 'eth-usdc'])(
    'gives the token on that chain alone for %s',
    code => {
      expect(upgradeCurrencyCodes(makeLookup(), [code])).toEqual([
        { pluginId: 'ethereum', tokenId: 'usdc' }
      ])
    }
  )

  it('gives nothing when the chain is not loaded', () => {
    const lookup = makeLookup({ ETH: ['abstract', 'arbitrum'] })
    expect(upgradeCurrencyCodes(lookup, ['ETH-ETH'])).toEqual([])
  })

  it('gives the first chain for a shared code with no set meaning', () => {
    expect(upgradeCurrencyCodes(makeLookup(), ['RUNE-RUNE'])).toEqual([
      { pluginId: 'thorchainrune', tokenId: null }
    ])
  })

  it('gives nothing for an unknown chain', () => {
    expect(upgradeCurrencyCodes(makeLookup(), ['NOPE-USDC'])).toEqual([])
  })

  it('gives every chain for a plain code', () => {
    expect(upgradeCurrencyCodes(makeLookup(), ['ETH'])).toEqual(
      SHARED_CODES.ETH.map(pluginId => ({ pluginId, tokenId: null }))
    )
  })

  it('gives undefined for no codes', () => {
    expect(upgradeCurrencyCodes(makeLookup(), [])).toBeUndefined()
    expect(upgradeCurrencyCodes(makeLookup())).toBeUndefined()
  })
})

describe('the plugins that share a code', () => {
  it.each(['BTC', 'ETH', 'BNB', 'POL', 'FIL'])('exist for %s', code => {
    const known = Object.keys(
      buildCurrencyPlugins({ corePlugins: {}, swapPlugins: {} })
    )
    expect(known).toEqual(expect.arrayContaining(SHARED_CODES[code]))
  })
})
