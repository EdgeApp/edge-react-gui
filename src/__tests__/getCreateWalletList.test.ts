import { describe, expect, test } from '@jest/globals'
import type { EdgeAccount, EdgeCurrencyConfig } from 'edge-core-js'

import { getCreateWalletList } from '../selectors/getCreateWalletList'
import { isKeysOnlyPlugin } from '../util/CurrencyInfoHelpers'
import { makeFakeCurrencyConfig } from '../util/fake/fakeCurrencyConfig'

const makeTestAccount = (pluginIds: string[]): EdgeAccount => {
  const currencyConfig: Record<string, EdgeCurrencyConfig> = {}
  for (const pluginId of pluginIds) {
    currencyConfig[pluginId] = makeFakeCurrencyConfig({
      pluginId,
      walletType: `wallet:${pluginId}`
    })
  }
  return { currencyConfig, currencyWallets: {} } as unknown as EdgeAccount
}

describe('isKeysOnlyPlugin', () => {
  test('is true for UFO', () => {
    expect(isKeysOnlyPlugin('ufo')).toBe(true)
  })
})

describe('getCreateWalletList', () => {
  test('omits the keys-only UFO', () => {
    const account = makeTestAccount(['ufo', 'qtum'])
    const pluginIds = getCreateWalletList(account).map(item => item.pluginId)

    expect(pluginIds).toEqual(['qtum'])
  })
})
