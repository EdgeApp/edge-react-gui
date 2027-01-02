import { describe, expect, it } from '@jest/globals'

import { btcCurrencyInfo } from '../../util/fake/fakeBtcInfo'
import { makeTestWallet } from '../../util/fake/fakeSearchTestData'
import { getMigrateWalletItemList } from '../../util/getMigrateWalletItemList'

describe('getMigrateWalletItemList', () => {
  it('lists the wallets with a balance that can sign', () => {
    const makeWallet = (
      id: string,
      canSign: boolean,
      balance: string
    ): any => ({
      ...makeTestWallet(btcCurrencyInfo, id),
      id,
      balanceMap: new Map([[null, balance]]),
      canSign
    })
    const items = getMigrateWalletItemList({
      full: makeWallet('full', true, '100'),
      viewOnly: makeWallet('viewOnly', false, '100'),
      empty: makeWallet('empty', true, '0')
    })
    expect(items.map(item => item.createWalletId)).toEqual(['full'])
  })
})
