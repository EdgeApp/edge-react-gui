import { describe, expect, it, jest } from '@jest/globals'
import type { EdgeCurrencyWallet } from 'edge-core-js'

import { getNewAccountAddress } from '../../util/newAccountAddress'

const OWN_ADDRESS = '0x0d73358506663d484945BA85D0cd435ad610B0A0'

const makeFakeWallet = (
  pluginId: string,
  publicAddress: string = OWN_ADDRESS
): EdgeCurrencyWallet => {
  const wallet: unknown = {
    currencyInfo: { pluginId },
    getAddresses: async () => [{ addressType: 'publicAddress', publicAddress }]
  }
  return wallet as EdgeCurrencyWallet
}

describe('getNewAccountAddress', () => {
  it.each(['ethereum', 'sepolia'])(
    'gives %s an address the wallet does not own',
    async pluginId => {
      const address = await getNewAccountAddress(makeFakeWallet(pluginId))
      expect(address).toMatch(/^0x[0-9a-f]{40}$/)
      expect(address).not.toBe(OWN_ADDRESS.toLowerCase())
    }
  )

  it('is stable for one wallet and differs between wallets', async () => {
    const first = await getNewAccountAddress(makeFakeWallet('ethereum'))
    const again = await getNewAccountAddress(makeFakeWallet('ethereum'))
    const other = await getNewAccountAddress(
      makeFakeWallet('ethereum', '0x74f9452e22fe58e27575f176fc884729d88267ba')
    )
    expect(again).toBe(first)
    expect(other).not.toBe(first)
  })

  it.each(['bitcoin', 'polygon', 'arbitrum', 'base', 'solana'])(
    'leaves %s alone',
    async pluginId => {
      expect(await getNewAccountAddress(makeFakeWallet(pluginId))).toBe(
        undefined
      )
    }
  )
  it('gives nothing for a wallet with no address', async () => {
    const wallet = makeFakeWallet('ethereum')
    jest.spyOn(wallet, 'getAddresses').mockResolvedValue([])
    expect(await getNewAccountAddress(wallet)).toBe(undefined)
  })
})
