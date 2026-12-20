import { describe, expect, it, jest } from '@jest/globals'
import type {
  EdgeAccount,
  EdgeCurrencyWallet,
  EdgeSpendInfo
} from 'edge-core-js'

import type * as DefiUtils from '../plugins/stake-plugins/thorchainSavers/defiUtils'
import { getEvmSendGasLimit } from '../plugins/stake-plugins/thorchainSavers/defiUtils'
import { makeTcSaversPlugin } from '../plugins/stake-plugins/thorchainSavers/tcSaversPlugin'
import { ethCurrencyInfo } from '../util/fake/fakeEthInfo'
import type * as Network from '../util/network'

// Measured through the THORChain router under the EIP-2780 gas rules:
const NEW_VAULT_DEPOSIT_GAS = 240113

const OWN_ADDRESS = '0x0d73358506663d484945BA85D0cd435ad610B0A0'

jest.mock('../util/network', () => {
  const replies: Record<string, unknown> = {
    'thorchain/pools': [{ asset: 'ETH.ETH', savers_depth: '1000' }],
    'thorchain/inbound_addresses': [
      {
        address: '0x1111111111111111111111111111111111111111',
        chain: 'ETH',
        halted: false,
        outbound_fee: '1000',
        router: '0x2222222222222222222222222222222222222222'
      }
    ]
  }
  const claim = {
    tcy_claimer: [{ asset: 'ETH.ETH', l1_address: '', amount: '500' }]
  }
  return {
    ...jest.requireActual<typeof Network>('../util/network'),
    fetchInfo: async () => ({ ok: false }),
    fetchWaterfall: async (_servers: string[], path: string) => ({
      ok: true,
      json: async () => replies[path] ?? claim
    })
  }
})

// The real encoder opens an Ethereum provider:
jest.mock('../plugins/stake-plugins/thorchainSavers/defiUtils', () => ({
  ...jest.requireActual<typeof DefiUtils>(
    '../plugins/stake-plugins/thorchainSavers/defiUtils'
  ),
  getEvmDepositWithExpiryData: async () => '0x1234'
}))

describe('getEvmSendGasLimit', () => {
  it('covers an ETH deposit to a vault with no account', () => {
    expect(Number(getEvmSendGasLimit('ethereum'))).toBeGreaterThan(
      NEW_VAULT_DEPOSIT_GAS
    )
  })

  it.each(['avalanche', 'binancesmartchain'])(
    'keeps the existing limit on %s',
    pluginId => {
      expect(getEvmSendGasLimit(pluginId)).toBe('80000')
    }
  )
})

describe('TCY claim from an ETH wallet', () => {
  it('sends enough gas to reach a vault with no account', async () => {
    const spends: EdgeSpendInfo[] = []
    const fakeWallet: unknown = {
      balanceMap: new Map([[null, '1000000000000000000']]),
      currencyConfig: { currencyInfo: ethCurrencyInfo, allTokens: {} },
      currencyInfo: ethCurrencyInfo,
      getReceiveAddress: async () => ({ publicAddress: OWN_ADDRESS }),
      id: 'ethWallet',
      makeSpend: async (spendInfo: EdgeSpendInfo) => {
        spends.push(spendInfo)
        return { networkFee: '100000' }
      }
    }
    const fakeAccount: unknown = {
      currencyWallets: {
        runeWallet: {
          currencyInfo: { pluginId: 'thorchainrune' },
          enabledTokenIds: ['tcy'],
          getAddresses: async () => [{ publicAddress: 'thor1fake' }]
        }
      },
      getDisplayPublicKey: async () => OWN_ADDRESS
    }

    const plugin = await makeTcSaversPlugin('ethereum', { initOptions: {} })
    await plugin?.fetchChangeQuote({
      account: fakeAccount as EdgeAccount,
      action: 'claim',
      currencyCode: 'ETH',
      nativeAmount: '0',
      stakePolicyId: 'tcsavers/ethereum:eth=ethereum:eth',
      tokenId: null,
      wallet: fakeWallet as EdgeCurrencyWallet
    })

    expect(spends).toHaveLength(1)
    expect(Number(spends[0].customNetworkFee?.gasLimit)).toBeGreaterThan(
      NEW_VAULT_DEPOSIT_GAS
    )
  })
})
