import { describe, expect, it } from '@jest/globals'

import { SPECIAL_CURRENCY_INFO } from '../constants/WalletAndCurrencyConstants'
import { edgeConfig } from '../theme/edgeConfig'
import type { EdgeAsset } from '../types/types'
import { currencyPlugins } from '../util/corePlugins'

const { defaultWallets, priorityWallets = [] } = edgeConfig

const pluginIdsOf = (assets: EdgeAsset[]): string[] =>
  assets.map(asset => asset.pluginId)

describe('edgeConfig new-account wallets', () => {
  it('selects the expected default wallets', () => {
    expect(pluginIdsOf(defaultWallets)).toEqual([
      'bitcoin',
      'ethereum',
      'solana',
      'tron',
      'hyperevm',
      'litecoin',
      'dash'
    ])
  })

  it('pins the expected priority wallets', () => {
    expect(pluginIdsOf(priorityWallets)).toEqual(['monero', 'zcash'])
  })

  it('lists no wallet as both a default and a priority', () => {
    const defaultIds = new Set(pluginIdsOf(defaultWallets))
    expect(
      pluginIdsOf(priorityWallets).filter(id => defaultIds.has(id))
    ).toEqual([])
  })

  it('names real, creatable mainnet wallets', () => {
    for (const asset of [...defaultWallets, ...priorityWallets]) {
      expect(asset.tokenId).toBeNull()
      expect(Object.keys(currencyPlugins)).toContain(asset.pluginId)
      expect(
        SPECIAL_CURRENCY_INFO[asset.pluginId]?.initWalletName
      ).toBeDefined()
    }
  })

  it('keeps every default out of keys-only mode', () => {
    for (const { pluginId } of defaultWallets) {
      expect(SPECIAL_CURRENCY_INFO[pluginId]?.keysOnlyMode).not.toBe(true)
    }
  })
})
