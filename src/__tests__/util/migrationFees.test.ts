import { beforeEach, describe, expect, it, jest } from '@jest/globals'
import { type EdgeTokenId, InsufficientFundsError } from 'edge-core-js'

import { lstrings } from '../../locales/strings'
import { makeFakeCurrencyConfig } from '../../util/fake/fakeCurrencyConfig'
import { ethCurrencyInfo } from '../../util/fake/fakeEthInfo'
import {
  checkMigrationFees,
  emptyTransaction,
  formatMigrationFee,
  getMigrationRowError,
  getMigrationSendAmount,
  saveSentTransaction,
  subtractPaidFees
} from '../../util/migrationFees'

const mockShowError = jest.fn<(error: unknown) => void>()
jest.mock('../../components/services/AirshipInstance', () => ({
  showError: (error: unknown) => {
    mockShowError(error)
  }
}))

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

describe('getMigrationSendAmount', () => {
  /** Quotes the whole balance, which changes to each new balance in turn. */
  const getAmount = async (
    startBalance: string,
    balancesDuringLookups: string[]
  ): Promise<string> => {
    const balanceMap = new Map<EdgeTokenId, string>([['usdc', startBalance]])
    return await getMigrationSendAmount({
      feeTotals: new Map([['usdc', '100']]),
      spendInfo: { tokenId: 'usdc', spendTargets: [] },
      startBalances: new Map([['usdc', '1000']]),
      wallet: {
        balanceMap,
        getMaxSpendable: async () => {
          const maxAmount = balanceMap.get('usdc') ?? '0'
          const newBalance = balancesDuringLookups.shift()
          if (newBalance != null) balanceMap.set('usdc', newBalance)
          return maxAmount
        }
      }
    })
  }

  it('takes off a fee the balance does not show yet', async () => {
    expect(await getAmount('1000', [])).toBe('900')
  })

  it('does not take off a fee the balance already shows', async () => {
    expect(await getAmount('900', [])).toBe('900')
  })

  it('takes off only the part the balance does not show', async () => {
    expect(await getAmount('960', [])).toBe('900')
  })

  it('looks again if the balance changes during the lookup', async () => {
    expect(await getAmount('1000', ['900'])).toBe('900')
  })

  it('leaves nothing behind if the lookup sees a new balance', async () => {
    const balanceMap = new Map<EdgeTokenId, string>([['usdc', '1000']])
    const amount = await getMigrationSendAmount({
      feeTotals: new Map([['usdc', '100']]),
      spendInfo: { tokenId: 'usdc', spendTargets: [] },
      startBalances: new Map(balanceMap),
      wallet: {
        balanceMap,
        getMaxSpendable: async () => {
          balanceMap.set('usdc', '900')
          return '900'
        }
      }
    })
    expect(amount).toBe('900')
  })

  it('never overspends if the balance keeps changing', async () => {
    const amount = await getAmount('1000', ['990', '980', '900'])
    expect(Number(amount)).toBeLessThanOrEqual(900)
  })

  it('does not count a deposit as a fee', async () => {
    expect(await getAmount('1500', [])).toBe('1400')
  })
})

describe('saveSentTransaction', () => {
  it('shows a failure without throwing it', async () => {
    mockShowError.mockClear()
    const error = new Error('Disk full')
    await saveSentTransaction(
      {
        saveTx: async () => {
          throw error
        }
      },
      emptyTransaction
    )
    expect(mockShowError).toHaveBeenCalledWith(error)
  })
})

describe('getMigrationRowError', () => {
  beforeEach(() => {
    mockShowError.mockClear()
  })

  it('keeps an insufficient funds error for the row', () => {
    const error = new InsufficientFundsError({ tokenId: 'usdc' })
    expect(getMigrationRowError(error)).toBe(error)
    expect(mockShowError).not.toHaveBeenCalled()
  })

  it('shows the original of any other error', () => {
    const error = new Error('Network request failed')
    expect(getMigrationRowError(error).message).toBe(
      lstrings.migrate_unknown_error_fragment
    )
    expect(mockShowError).toHaveBeenCalledWith(error)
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

  it('uses the denomination the user picked', () => {
    const fee = { tokenId: 'usdc', nativeAmount: '100000000' }
    const denominationSettings = {
      ethereum: {
        USDC: { name: 'cents', multiplier: '1000000', symbol: undefined }
      }
    }
    expect(formatMigrationFee({ ...params, denominationSettings, fee })).toBe(
      'cents 100 ($ 0.00)'
    )
  })
})
