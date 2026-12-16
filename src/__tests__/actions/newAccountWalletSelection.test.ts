import { describe, expect, it } from '@jest/globals'

import { getNewAccountWalletSelection } from '../../actions/LoginActions'

describe('getNewAccountWalletSelection', () => {
  const appConfig = {
    defaultWallets: [{ pluginId: 'bitcoin', tokenId: null }],
    priorityWallets: [{ pluginId: 'monero', tokenId: null }]
  }

  it('uses the app defaults and priority wallets', () => {
    expect(getNewAccountWalletSelection(undefined, appConfig)).toEqual({
      defaultSelection: [{ pluginId: 'bitcoin', tokenId: null }],
      prioritySelection: [{ pluginId: 'monero', tokenId: null }]
    })
  })

  it('pins nothing when the config has no priority wallets', () => {
    expect(
      getNewAccountWalletSelection(undefined, {
        defaultWallets: appConfig.defaultWallets
      })
    ).toEqual({
      defaultSelection: [{ pluginId: 'bitcoin', tokenId: null }],
      prioritySelection: []
    })
  })

  it('uses the referral assets and pins nothing for a referral', () => {
    const referralAssets = [{ pluginId: 'ethereum', tokenId: null }]
    expect(getNewAccountWalletSelection(referralAssets, appConfig)).toEqual({
      defaultSelection: referralAssets,
      prioritySelection: []
    })
  })
})
