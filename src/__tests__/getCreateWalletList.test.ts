import { describe, expect, test } from '@jest/globals'
import type { EdgeAccount } from 'edge-core-js'

import { getCreateWalletList } from '../selectors/getCreateWalletList'
import { isKeysOnlyPlugin } from '../util/CurrencyInfoHelpers'
import { makeTestCurrencyInfo } from '../util/fake/fakeSearchTestData'

const makeTestAccount = (pluginIds: string[]): EdgeAccount => {
  const currencyConfig: Record<string, unknown> = {}
  for (const pluginId of pluginIds) {
    currencyConfig[pluginId] = {
      builtinTokens: {},
      currencyInfo: makeTestCurrencyInfo({
        pluginId,
        walletType: `wallet:${pluginId}`
      })
    }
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
    const account = makeTestAccount(['groestlcoin', 'qtum'])
    const pluginIds = getCreateWalletList(account).map(item => item.pluginId)

    expect(pluginIds).toEqual(['qtum'])
  })
})
