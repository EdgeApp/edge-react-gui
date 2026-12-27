import { describe, expect, it } from '@jest/globals'
import type { EdgeTransaction } from 'edge-core-js'

import { getMainnetFee } from '../../util/getMainnetFee'

const getFee = (fees: Partial<EdgeTransaction>): string => {
  const transaction: unknown = { networkFee: '0', networkFees: [], ...fees }
  return getMainnetFee(transaction as EdgeTransaction)
}

describe('getMainnetFee', () => {
  it('reads the mainnet entry of a fee list', () => {
    const networkFees = [
      { tokenId: 'token', nativeAmount: '5' },
      { tokenId: null, nativeAmount: '7' }
    ]
    expect(getFee({ networkFees })).toBe('7')
  })

  it('is zero when the fee is only paid in a token', () => {
    const networkFees = [{ tokenId: 'token', nativeAmount: '5' }]
    expect(getFee({ networkFee: '5', networkFees })).toBe('0')
  })

  it('uses the older fields when an engine gives no fee list', () => {
    expect(getFee({ networkFee: '7' })).toBe('7')
    expect(getFee({ networkFee: '0', parentNetworkFee: '9' })).toBe('9')
  })
})
