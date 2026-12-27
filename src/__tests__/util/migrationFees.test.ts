import { describe, expect, it } from '@jest/globals'
import type { EdgeTokenId } from 'edge-core-js'

import { makeFakeCurrencyConfig } from '../../util/fake/fakeCurrencyConfig'
import { ethCurrencyInfo } from '../../util/fake/fakeEthInfo'
import {
  checkMigrationFees,
  formatMigrationFee,
  subtractPaidFees
} from '../../util/migrationFees'

const catchError = (f: () => void): unknown => {
  try {
    f()
  } catch (error: unknown) {
    return error
  }
}

describe('checkMigrationFees', () => {
  it('accepts fees equal to the balance', () => {
    const balances = new Map<EdgeTokenId, string>([
      [null, '7'],
      ['usdc', '100']
    ])
    expect(() => {
      checkMigrationFees(balances, balances)
    }).not.toThrow()
  })

  it('names the token that cannot pay its fee', () => {
    const error = catchError(() => {
      checkMigrationFees(
        new Map([
          [null, '1000'],
          ['usdc', '99']
        ]),
        new Map([
          [null, '7'],
          ['usdc', '100']
        ])
      )
    })
    expect(error).toMatchObject({
      name: 'InsufficientFundsError',
      tokenId: 'usdc',
      networkFee: '100'
    })
  })

  it('treats an unknown balance as empty', () => {
    const error = catchError(() => {
      checkMigrationFees(new Map(), new Map([[null, '1']]))
    })
    expect(error).toMatchObject({ tokenId: null, networkFee: '1' })
  })
})

describe('subtractPaidFees', () => {
  const feeTotals = new Map<EdgeTokenId, string>([
    [null, '7'],
    ['usdc', '100']
  ])

  it('takes off only the fees paid in the same asset', () => {
    expect(subtractPaidFees(feeTotals, null, '1000')).toBe('993')
    expect(subtractPaidFees(feeTotals, 'usdc', '1000')).toBe('900')
    expect(subtractPaidFees(feeTotals, 'purr', '1000')).toBe('1000')
  })

  it('throws when nothing is left to send', () => {
    const error = catchError(() => {
      subtractPaidFees(feeTotals, 'usdc', '100')
    })
    expect(error).toMatchObject({
      name: 'InsufficientFundsError',
      tokenId: 'usdc'
    })
  })
})

describe('formatMigrationFee', () => {
  const currencyConfig = makeFakeCurrencyConfig(ethCurrencyInfo, {
    usdc: {
      currencyCode: 'USDC',
      displayName: 'USD Coin',
      denominations: [{ name: 'USDC', multiplier: '100000000' }],
      networkLocation: undefined
    }
  })
  const params = {
    currencyConfig,
    denominationSettings: {},
    exchangeRates: { crypto: {}, fiat: {} },
    isoFiatCurrencyCode: 'iso:USD'
  }

  it('uses the denomination of the token that pays', () => {
    const fee = { tokenId: 'usdc', nativeAmount: '100000000' }
    expect(formatMigrationFee({ ...params, fee })).toBe('USDC 1 ($ 0.00)')
  })

  it('uses the mainnet denomination', () => {
    const fee = { tokenId: null, nativeAmount: '2000000000000000000' }
    expect(formatMigrationFee({ ...params, fee })).toBe('Ξ 2 ($ 0.00)')
  })
})
