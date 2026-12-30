import { describe, expect, it } from '@jest/globals'
import type {
  EdgeCurrencyInfo,
  EdgeCurrencyWallet,
  EdgeSpendInfo
} from 'edge-core-js'

import { getSpecialCurrencyInfo } from '../../../../constants/WalletAndCurrencyConstants'
import { getMaxSpendExchangeAmount } from '../../../../plugins/ramps/utils/getMaxSpendExchangeAmount'
import { btcCurrencyInfo } from '../../../../util/fake/fakeBtcInfo'
import { ethCurrencyInfo } from '../../../../util/fake/fakeEthInfo'
import { getNewAccountAddress } from '../../../../util/newAccountAddress'

const OWN_ADDRESS = '0x0d73358506663d484945BA85D0cd435ad610B0A0'

const makeFakeWallet = (
  currencyInfo: EdgeCurrencyInfo,
  maxAmount: string,
  addresses = [{ addressType: 'publicAddress', publicAddress: OWN_ADDRESS }]
): { wallet: EdgeCurrencyWallet; spends: EdgeSpendInfo[] } => {
  const spends: EdgeSpendInfo[] = []
  const wallet: unknown = {
    currencyInfo,
    getAddresses: async () => addresses,
    getMaxSpendable: async (spendInfo: EdgeSpendInfo) => {
      spends.push(spendInfo)
      return maxAmount
    }
  }
  return { wallet: wallet as EdgeCurrencyWallet, spends }
}

describe('getMaxSpendExchangeAmount', () => {
  it('prices ethereum against an address with no account', async () => {
    const { wallet, spends } = makeFakeWallet(
      ethCurrencyInfo,
      '1500000000000000000'
    )
    const amount = await getMaxSpendExchangeAmount(
      wallet,
      null,
      ethCurrencyInfo.denominations[0]
    )

    expect(amount).toBe('1.5')
    expect(spends).toEqual([
      {
        tokenId: null,
        networkFeeOption: 'high',
        spendTargets: [{ publicAddress: await getNewAccountAddress(wallet) }]
      }
    ])
  })

  it('keeps the fixed address on other chains', async () => {
    const { wallet, spends } = makeFakeWallet(btcCurrencyInfo, '150000000')
    await getMaxSpendExchangeAmount(
      wallet,
      null,
      btcCurrencyInfo.denominations[0]
    )

    const { dummyPublicAddress } = getSpecialCurrencyInfo('bitcoin')
    expect(spends.map(spend => spend.spendTargets)).toEqual([
      [{ publicAddress: dummyPublicAddress ?? OWN_ADDRESS }]
    ])
  })

  it('prices zcash against its transparent address', async () => {
    const { wallet, spends } = makeFakeWallet(
      { ...btcCurrencyInfo, pluginId: 'zcash' },
      '150000000',
      [
        { addressType: 'unifiedAddress', publicAddress: 'u1fake' },
        { addressType: 'transparentAddress', publicAddress: 't1fake' }
      ]
    )
    await getMaxSpendExchangeAmount(
      wallet,
      null,
      btcCurrencyInfo.denominations[0]
    )
    expect(spends[0].spendTargets).toEqual([{ publicAddress: 't1fake' }])
  })

  it('uses the fixed address of a chain that has one', async () => {
    const { wallet, spends } = makeFakeWallet(
      { ...btcCurrencyInfo, pluginId: 'abstract' },
      '150000000'
    )
    await getMaxSpendExchangeAmount(
      wallet,
      null,
      btcCurrencyInfo.denominations[0]
    )
    const { dummyPublicAddress } = getSpecialCurrencyInfo('abstract')
    expect(dummyPublicAddress).toBeDefined()
    expect(spends[0].spendTargets).toEqual([
      { publicAddress: dummyPublicAddress }
    ])
  })

  it('fails when there is no address to price', async () => {
    const { wallet, spends } = makeFakeWallet(
      { ...btcCurrencyInfo, pluginId: 'chainWithoutDummyAddress' },
      '150000000',
      []
    )
    await expect(
      getMaxSpendExchangeAmount(wallet, null, btcCurrencyInfo.denominations[0])
    ).rejects.toThrow('No address to price')
    expect(spends).toEqual([])
  })
})
