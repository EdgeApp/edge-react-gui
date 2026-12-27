import { describe, expect, it, jest } from '@jest/globals'
import type { EdgeCurrencyWallet } from 'edge-core-js'
import type * as EthersModule from 'ethers'

import { makeEthereumKilnAdapter } from '../../plugins/stake-plugins/generic/policyAdapters/EthereumKilnAdaptor'
import type { ChangeQuote } from '../../plugins/stake-plugins/types'
import { ethCurrencyInfo } from '../../util/fake/fakeEthInfo'

// Measured with the mainnet Kiln contracts under the EIP-2780 gas rules:
const FIRST_STAKE_GAS = 395252
const EXIT_GAS = 758072
const CLAIM_GAS = 178226

const OWN_ADDRESS = '0x0d73358506663d484945BA85D0cd435ad610B0A0'
const KILN_ADDRESS = '0xEb4d67DBa18b3bE04484dFC7B7c2780E8D32A79d'

let mockTicketCount = 1

// A gas price of 1 makes the quoted network fee equal the gas limit:
jest.mock('../../plugins/stake-plugins/util/rpcProviders', () => ({
  getStakingProvider: () => {
    const { BigNumber, ethers } =
      jest.requireActual<typeof EthersModule>('ethers')
    const provider = new ethers.providers.StaticJsonRpcProvider(
      'http://localhost',
      1
    )
    provider.getFeeData = async () => ({
      gasPrice: BigNumber.from(1),
      lastBaseFeePerGas: BigNumber.from(1),
      maxFeePerGas: BigNumber.from(1),
      maxPriorityFeePerGas: BigNumber.from(1)
    })
    provider.getTransactionCount = async () => 0
    return provider
  }
}))

jest.mock('../../plugins/stake-plugins/generic/util/KilnApi', () => ({
  makeKilnApi: () => ({
    ethGetOnChainOperations: async () =>
      Array.from({ length: mockTicketCount }, (_, i) => ({
        type: 'exit',
        ticket_status: 'fulfillable',
        size: '1000',
        ticket_id: String(i + 1),
        cask_ids: ['1']
      })),
    ethGetOnChainStakes: async () => [
      {
        integration_address: '0xEb4d67DBa18b3bE04484dFC7B7c2780E8D32A79d',
        balance: '1000',
        shares_balance: '1000'
      }
    ]
  })
}))

const adapter = makeEthereumKilnAdapter({
  stakePolicyId: 'ethereum_kiln',
  stakeProviderInfo: {
    displayName: 'Kiln',
    pluginId: 'ethereum',
    stakeProviderId: 'ethereum_pooled_kiln'
  },
  parentPluginId: 'ethereum',
  parentCurrencyCode: 'ETH',
  adapterConfig: {
    type: 'ethereum-pooled-kiln',
    pluginId: 'ethereum',
    apiKey: 'fake',
    baseUrl: 'http://localhost',
    contractAddress: KILN_ADDRESS,
    exitQueueAddress: '0x8d6Fd650500f82c7D978a440348e5a9b886943bF'
  },
  stakeAssets: [{ pluginId: 'ethereum', tokenId: null, currencyCode: 'ETH' }],
  rewardAssets: [{ pluginId: 'ethereum', tokenId: null, currencyCode: 'ETH' }]
})

const fakeWallet: unknown = {
  currencyInfo: ethCurrencyInfo,
  getReceiveAddress: async () => ({ publicAddress: OWN_ADDRESS })
}
const wallet = fakeWallet as EdgeCurrencyWallet
const asset = { pluginId: 'ethereum', tokenId: null, currencyCode: 'ETH' }

const getGasLimit = (quote: ChangeQuote): number => {
  const fee = quote.allocations.find(
    allocation => allocation.allocationType === 'networkFee'
  )
  return Number(fee?.nativeAmount)
}

describe('Ethereum Kiln gas limits', () => {
  it('covers a first stake', async () => {
    const quote = await adapter.fetchStakeQuote(wallet, asset, '1000')
    expect(getGasLimit(quote)).toBeGreaterThan(FIRST_STAKE_GAS)
  })

  it('covers an unstake', async () => {
    const quote = await adapter.fetchUnstakeQuote(wallet, asset, '500')
    expect(getGasLimit(quote)).toBeGreaterThan(EXIT_GAS)
  })

  it.each([1, 10])('covers a claim of %d tickets', async ticketCount => {
    mockTicketCount = ticketCount
    const quote = await adapter.fetchClaimQuote(wallet, asset, '1000')
    expect(getGasLimit(quote)).toBeGreaterThan(ticketCount * CLAIM_GAS)
  })
})
