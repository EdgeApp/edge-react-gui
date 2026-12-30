import { describe, expect, test } from '@jest/globals'
import type { EdgeAccount, EdgeCurrencyConfig } from 'edge-core-js'

import { getCreateWalletList } from '../selectors/getCreateWalletList'
import { isKeysOnlyPlugin } from '../util/CurrencyInfoHelpers'
import { makeFakeCurrencyConfig } from '../util/fake/fakeCurrencyConfig'
import { makeTestCurrencyInfo } from '../util/fake/fakeSearchTestData'

const makeTestAccount = (pluginIds: string[]): EdgeAccount => {
  const currencyConfig: Record<string, EdgeCurrencyConfig> = {}
  for (const pluginId of pluginIds) {
    currencyConfig[pluginId] = makeFakeCurrencyConfig(
      makeTestCurrencyInfo({ pluginId, walletType: `wallet:${pluginId}` })
    )
  }
  return { currencyConfig, currencyWallets: {} } as unknown as EdgeAccount
}

describe('isKeysOnlyPlugin', () => {
  test('is true for Groestlcoin', () => {
    expect(isKeysOnlyPlugin('groestlcoin')).toBe(true)
  })
})

describe('getCreateWalletList', () => {
  test('omits the keys-only Groestlcoin', () => {
    const pluginIds = getCreateWalletList(
      makeTestAccount(['groestlcoin', 'qtum'])
    ).map(item => item.pluginId)

    expect(pluginIds).toEqual(['qtum'])
  })
})
