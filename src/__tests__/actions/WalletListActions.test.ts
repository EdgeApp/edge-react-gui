import { afterEach, describe, expect, it, jest } from '@jest/globals'
import type { EdgeCurrencyConfig } from 'edge-core-js'
import { Linking } from 'react-native'

import { linkReferralWithCurrencies } from '../../actions/WalletListActions'
import { Airship } from '../../components/services/AirshipInstance'
import { lstrings } from '../../locales/strings'
import type { Dispatch, RootState } from '../../types/reduxTypes'
import { makeFakeCurrencyConfig } from '../../util/fake/fakeCurrencyConfig'
import { fakeNavigation } from '../../util/fake/fakeSceneProps'

interface FakeWallet {
  currencyInfo: { pluginId: string }
  getReceiveAddress: () => Promise<{ publicAddress: string }>
}

const makeWallet = (pluginId: string): FakeWallet => ({
  currencyInfo: { pluginId },
  getReceiveAddress: async () => ({ publicAddress: `${pluginId}-address` })
})

const bitcoingold = makeFakeCurrencyConfig({
  pluginId: 'bitcoingold',
  currencyCode: 'BTG'
})
const bitcoin = makeFakeCurrencyConfig({
  pluginId: 'bitcoin',
  currencyCode: 'BTC'
})

describe('linkReferralWithCurrencies', () => {
  const createCurrencyWallet = jest.fn()

  const follow = async (
    uri: string,
    currencyConfig: Record<string, EdgeCurrencyConfig>,
    currencyWallets: Record<string, FakeWallet>
  ): Promise<boolean> => {
    const state = {
      core: {
        account: { createCurrencyWallet, currencyConfig, currencyWallets }
      }
    }
    return await linkReferralWithCurrencies(fakeNavigation, uri)(
      jest.fn() as Dispatch,
      () => state as unknown as RootState
    )
  }

  afterEach(() => {
    jest.restoreAllMocks()
    createCurrencyWallet.mockReset()
  })

  it.each([
    'https://example.com/?to=%BTG%',
    'https://example.com/{{bitcoingold}}'
  ])('refuses a keys-only currency in %s', async uri => {
    const show = jest.spyOn(Airship, 'show')
    const openURL = jest.spyOn(Linking, 'openURL')

    // Without a wallet, it does not offer to create one:
    await expect(follow(uri, { bitcoingold }, {})).rejects.toThrow(
      lstrings.wallet_list_referral_link_currency_invalid
    )
    // With a wallet, it does not hand out the address:
    await expect(
      follow(uri, { bitcoingold }, { a: makeWallet('bitcoingold') })
    ).rejects.toThrow(lstrings.wallet_list_referral_link_currency_invalid)

    expect(show).not.toHaveBeenCalled()
    expect(createCurrencyWallet).not.toHaveBeenCalled()
    expect(openURL).not.toHaveBeenCalled()
  })

  it('skips a keys-only chain that shares its code with a live one', async () => {
    const openURL = jest.spyOn(Linking, 'openURL').mockResolvedValue(true)
    const deprecated = makeFakeCurrencyConfig({
      pluginId: 'bitcoingold',
      currencyCode: 'BTC'
    })

    await follow(
      'https://example.com/?to=%BTC%',
      { bitcoingold: deprecated, bitcoin },
      { a: makeWallet('bitcoingold'), b: makeWallet('bitcoin') }
    )
    expect(openURL).toHaveBeenCalledWith(
      'https://example.com/?to=bitcoin-address'
    )
  })
})
