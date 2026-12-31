import { describe, expect, it } from '@jest/globals'

import { currencyCodesToEdgeAssets } from '../../util/CurrencyInfoHelpers'
import {
  FAKE_USDC,
  makeFakeWalletAccount,
  makeSharedCodeConfigs
} from '../../util/fake/fakeSharedCodes'

describe('currencyCodesToEdgeAssets', () => {
  it('gives the chain each shared code means', () => {
    const account = makeFakeWalletAccount(makeSharedCodeConfigs())
    expect(
      currencyCodesToEdgeAssets(account, ['BTC', 'POL', 'BNB', 'ETH'])
    ).toEqual([
      { pluginId: 'bitcoin', tokenId: null },
      { pluginId: 'polygon', tokenId: null },
      { pluginId: 'binancesmartchain', tokenId: null },
      { pluginId: 'ethereum', tokenId: null }
    ])
  })

  it('gives a token and its chain', () => {
    const account = makeFakeWalletAccount(
      makeSharedCodeConfigs(undefined, { polygon: { usdc: FAKE_USDC } })
    )
    expect(currencyCodesToEdgeAssets(account, ['POL:USDC'])).toEqual([
      { pluginId: 'polygon', tokenId: null },
      { pluginId: 'polygon', tokenId: 'usdc' }
    ])
  })

  it('skips a code whose chain is not loaded', () => {
    const account = makeFakeWalletAccount(
      makeSharedCodeConfigs({ BTC: ['botanix'], POL: ['amoy', 'polygon'] })
    )
    expect(currencyCodesToEdgeAssets(account, ['BTC', 'POL'])).toEqual([
      { pluginId: 'polygon', tokenId: null }
    ])
  })
})
