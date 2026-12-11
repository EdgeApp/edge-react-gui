import type { EdgeCurrencyInfo } from 'edge-core-js'

import { btcCurrencyInfo } from './fakeBtcInfo'

/** Only the coin and its fake balance differ from the fake Bitcoin. */
export const zecCurrencyInfo: EdgeCurrencyInfo = {
  ...btcCurrencyInfo,
  assetDisplayName: 'Zcash',
  chainDisplayName: 'Zcash',
  currencyCode: 'ZEC',
  displayName: 'Zcash',
  pluginId: 'zcash',
  walletType: 'wallet:zcash',
  denominations: [{ name: 'ZEC', multiplier: '100000000', symbol: 'Z' }],
  defaultSettings: {
    customFeeSettings: [],
    publicAddress: 't1Zcash111111111111111111111111111',
    networkFee: '400',
    parentNetworkFee: '',
    balances: { ZEC: '10' }
  }
}
