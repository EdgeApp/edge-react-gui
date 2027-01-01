import { describe, expect, test } from '@jest/globals'
import { eq, log10 } from 'biggystring'
import type { EdgeTokenId, EdgeTransaction } from 'edge-core-js'

import type { GuiExchangeRates } from '../actions/ExchangeRateActions'
import { selectDisplayDenom } from '../selectors/DenominationSelectors'
import type { RootState } from '../types/reduxTypes'
import { btcCurrencyInfo } from '../util/fake/fakeBtcInfo'
import { makeFakeCurrencyConfig } from '../util/fake/fakeCurrencyConfig'
import { ethCurrencyInfo } from '../util/fake/fakeEthInfo'
import {
  convertNativeToDenomination,
  convertNativeToDisplay,
  convertNativeToExchange,
  convertTransactionFeeToDisplayFee,
  daysBetween,
  feeStyle,
  getNewArrayWithItem,
  getSupportedFiats,
  getTotalFiatAmountFromExchangeRates,
  isValidInput,
  maxPrimaryCurrencyConversionDecimals,
  MILLISECONDS_PER_DAY,
  precisionAdjust,
  roundedFee,
  roundToFiatPrecision,
  roundUpToLeastSignificant,
  sanitizeDecimalAmount,
  truncateDecimals,
  zerosAfterDecimal
} from '../util/utils'

describe('getTotalFiatAmountFromExchangeRates', function () {
  const tokenId = 'dc035d45d973e3ec169d2276ddab16f1e407384f'

  /** One wallet holding 2 ETH at $100 and 3 tokens at $1. */
  const makeState = (enabledTokenIds: string[]): RootState =>
    ({
      core: {
        account: {
          currencyWallets: {
            walletId: {
              id: 'walletId',
              balanceMap: new Map<EdgeTokenId, string>([
                [null, '2000000000000000000'],
                [tokenId, '3000000']
              ]),
              currencyConfig: {
                allTokens: {
                  [tokenId]: {
                    currencyCode: 'TOKEN',
                    denominations: [{ name: 'TOKEN', multiplier: '1000000' }]
                  }
                }
              },
              currencyInfo: ethCurrencyInfo,
              enabledTokenIds
            }
          }
        }
      },
      exchangeRates: {
        crypto: {
          [ethCurrencyInfo.pluginId]: {
            '': { 'iso:USD': { current: 100 } },
            [tokenId]: { 'iso:USD': { current: 1 } }
          }
        },
        fiat: {}
      }
    } as unknown as RootState)

  test('counts an enabled token', function () {
    const total = getTotalFiatAmountFromExchangeRates(
      makeState([tokenId]),
      'iso:USD'
    )
    expect(eq(total, '203')).toBe(true)
  })

  test('skips a disabled token that still has a balance', function () {
    const total = getTotalFiatAmountFromExchangeRates(makeState([]), 'iso:USD')
    expect(eq(total, '200')).toBe(true)
  })
})

describe('isValidInput', function () {
  describe('when input is valid', function () {
    test('1 => true', function () {
      const validInput = '1'
      const expected = true
      const actual = isValidInput(validInput)
      expect(actual).toBe(expected)
    })

    test('. => true', function () {
      const validInput = '.'
      const expected = true
      const actual = isValidInput(validInput)
      expect(actual).toBe(expected)
    })

    test('.0 => true', function () {
      const validInput = '.'
      const expected = true
      const actual = isValidInput(validInput)
      expect(actual).toBe(expected)
    })

    test('0.0 => true', function () {
      const validInput = '.'
      const expected = true
      const actual = isValidInput(validInput)
      expect(actual).toBe(expected)
    })

    test('0.01 => true', function () {
      const validInput = '.'
      const expected = true
      const actual = isValidInput(validInput)
      expect(actual).toBe(expected)
    })

    test('0 => true', function () {
      const validInput = '.'
      const expected = true
      const actual = isValidInput(validInput)
      expect(actual).toBe(expected)
    })
  })

  describe('when input is invalid', function () {
    test('R => false', function () {
      const invalidInput = 'R'
      const expected = false
      const actual = isValidInput(invalidInput)
      expect(actual).toBe(expected)
    })

    test('0R => false', function () {
      const invalidInput = '0R'
      const expected = false
      const actual = isValidInput(invalidInput)
      expect(actual).toBe(expected)
    })

    test('0.R => false', function () {
      const invalidInput = '0.R'
      const expected = false
      const actual = isValidInput(invalidInput)
      expect(actual).toBe(expected)
    })

    test('0.0. => false', function () {
      const invalidInput = '0.0.'
      const expected = false
      const actual = isValidInput(invalidInput)
      expect(actual).toBe(expected)
    })

    test('0.123q => false', function () {
      const invalidInput = '0.123q'
      const expected = false
      const actual = isValidInput(invalidInput)
      expect(actual).toBe(expected)
    })
  })
})

describe('convertNativeToDenomination', function () {
  test('100000000 => 1', function () {
    const nativeToDisplayRatio = '100000000'
    const nativeAmount = '100000000'
    const expected = '1'
    const actual =
      convertNativeToDenomination(nativeToDisplayRatio)(nativeAmount)
    expect(actual).toBe(expected)
  })
})

describe('convertNativeToDisplay', function () {
  test('100000000 => 1', function () {
    const nativeToDisplayRatio = '100000000'
    const nativeAmount = '100000000'
    const expected = '1'
    const actual = convertNativeToDisplay(nativeToDisplayRatio)(nativeAmount)
    expect(actual).toBe(expected)
  })
})

describe('convertNativeToExchange', function () {
  test('100000000 => 1', function () {
    const nativeToDisplayRatio = '100000000'
    const nativeAmount = '100000000'
    const expected = '1'
    const actual = convertNativeToExchange(nativeToDisplayRatio)(nativeAmount)
    expect(actual).toBe(expected)
  })
})

describe('truncateDecimals', function () {
  test('1 => 1', function () {
    const input = '1'
    const precision = 0
    const expected = '1'
    const actual = truncateDecimals(input, precision)
    expect(actual).toBe(expected)
  })

  test('1 => 1', function () {
    const input = '1'
    const precision = 8
    const expected = '1'
    const actual = truncateDecimals(input, precision)
    expect(actual).toBe(expected)
  })

  test('1.0 => 1', function () {
    const input = '1.0'
    const precision = 1
    const expected = '1.0'
    const actual = truncateDecimals(input, precision)
    expect(actual).toBe(expected)
  })

  test('1.123456789 => 1.0', function () {
    const input = '1.123456789'
    const precision = 1
    const expected = '1.1'
    const actual = truncateDecimals(input, precision)
    expect(actual).toBe(expected)
  })

  test('1.19 => 1.0', function () {
    const input = '1.19'
    const precision = 1
    const expected = '1.1'
    const actual = truncateDecimals(input, precision)
    expect(actual).toBe(expected)
  })

  test('1.123456789 to 0 => 1', function () {
    const input = '1.123456789'
    const precision = 0
    const expected = '1'
    const actual = truncateDecimals(input, precision)
    expect(actual).toBe(expected)
  })
})

describe('getNewArrayWithItem', function () {
  describe('returns new array', function () {
    test('input !== output', function () {
      const array = [1, 2, 3]
      const input = 4
      const expected = array
      const actual = getNewArrayWithItem(array, input)
      expect(actual).not.toBe(expected)
    })
  })

  describe('when array includes item', function () {
    test('[1, 2, 3] => [1, 2, 3]', function () {
      const array = [1, 2, 3]
      const input = 1
      const expected = [1, 2, 3]
      const actual = getNewArrayWithItem(array, input)
      expect(actual).toEqual(expected)
    })
  })

  describe('when array does not include item', function () {
    test('[1, 2, 3] => [1, 2, 3, 4]', function () {
      const array = [1, 2, 3]
      const input = 4
      const expected = [1, 2, 3, 4]
      const actual = getNewArrayWithItem(array, input)
      expect(actual).toEqual(expected)
    })
  })
})

describe('getSupportedFiats', function () {
  test('resolves to array of object {value, label}', function () {
    const supportedFiats = getSupportedFiats()
    supportedFiats.forEach(fiat => {
      expect(fiat).toEqual(
        expect.objectContaining({
          label: expect.any(String),
          value: expect.any(String)
        })
      )
    })
  })
})

describe('daysBetween', () => {
  test('1 day', () => {
    const start = 0
    const end = 1
    const days = end - start
    const a = new Date(MILLISECONDS_PER_DAY * start)
    const b = new Date(MILLISECONDS_PER_DAY * end)
    expect(daysBetween(a.valueOf(), b.valueOf())).toEqual(days)
  })

  test('5 days', () => {
    const start = 0
    const end = 5
    const days = end - start
    const a = MILLISECONDS_PER_DAY * start
    const b = MILLISECONDS_PER_DAY * end
    expect(daysBetween(a, b)).toEqual(days)
  })

  test('15.75 days', () => {
    const start = 10
    const end = 25.75
    const days = end - start
    const a = MILLISECONDS_PER_DAY * start
    const b = MILLISECONDS_PER_DAY * end
    expect(daysBetween(a, b)).toEqual(days)
  })
})

describe('Sanitize Decimal Amount', function () {
  const maxEntryDecimals = 2
  test('Replace all commas into periods', function () {
    const input = ','
    const expected = '.'
    expect(sanitizeDecimalAmount(input, maxEntryDecimals)).toBe(expected)
  })
  test('Remove characters except numbers and decimal separator', function () {
    const input = 'qwertyuiopasdfghjklzxcvbnm1234567890,.'
    const expected = '1234567890.'
    expect(sanitizeDecimalAmount(input, maxEntryDecimals)).toBe(expected)
  })

  test('Trunctuate Decimals', function () {
    const input = '.13213'
    const expected = '.13'
    expect(sanitizeDecimalAmount(input, maxEntryDecimals)).toBe(expected)
  })

  test('Remove additional decimal separator', function () {
    const input = '123.456.789'
    const expected = '123.45'
    expect(sanitizeDecimalAmount(input, maxEntryDecimals)).toBe(expected)
  })
})

describe('precisionAdjust', function () {
  const tests = {
    'BTC for precision adjustment and max conversion decimal': {
      input: {
        displayDenominationMultiplier: '100000000',
        primaryExchangeMultiplier: '100000000',
        secondaryExchangeMultiplier: '100',
        exchangeSecondaryToPrimaryRatio: 32533.217120011082
      },
      output: {
        precisionAdjustmentValue: 0,
        maxPrimaryCurrencyConversionDecimals: 8
      }
    },
    'ETH for precision adjustment and max conversion decimal': {
      input: {
        displayDenominationMultiplier: '1000000000000000000',
        primaryExchangeMultiplier: '1000000000000000000',
        secondaryExchangeMultiplier: '100',
        exchangeSecondaryToPrimaryRatio: 1359.8708229894155
      },
      output: {
        precisionAdjustmentValue: 11,
        maxPrimaryCurrencyConversionDecimals: 7
      }
    }
  }

  for (const key of Object.keys(tests)) {
    const { input, output } = tests[key as keyof typeof tests]
    const {
      displayDenominationMultiplier,
      primaryExchangeMultiplier,
      secondaryExchangeMultiplier,
      exchangeSecondaryToPrimaryRatio
    } = input

    test(key, function () {
      const precisionAdjustmentValue = precisionAdjust({
        primaryExchangeMultiplier,
        secondaryExchangeMultiplier,
        exchangeSecondaryToPrimaryRatio
      })
      expect(precisionAdjustmentValue).toBe(output.precisionAdjustmentValue)
      expect(
        maxPrimaryCurrencyConversionDecimals(
          log10(displayDenominationMultiplier),
          precisionAdjustmentValue
        )
      ).toBe(output.maxPrimaryCurrencyConversionDecimals)
    })
  }
})

describe('roundToFiatPrecision', function () {
  test('keeps the decimals that matter at the rate', function () {
    expect(
      roundToFiatPrecision({
        nativeAmount: '17710602793722079',
        displayMultiplier: '1000000000000000000',
        exchangeMultiplier: '1000000000000000000',
        fiatMultiplier: '100',
        exchangeRate: 2258.5
      })
    ).toEqual({
      displayAmount: '0.0177106',
      nativeAmount: '17710600000000000'
    })
  })

  test('rounds in the display denomination', function () {
    expect(
      roundToFiatPrecision({
        nativeAmount: '44444444',
        displayMultiplier: '100000',
        exchangeMultiplier: '100000000',
        fiatMultiplier: '100',
        exchangeRate: 3000
      })
    ).toEqual({ displayAmount: '444.4444', nativeAmount: '44444440' })
  })
})

describe('getDisplayDenomination', function () {
  const state = {
    ui: {
      settings: {
        denominationSettings: {
          bitcoin: {
            BTC: {
              multiplier: '1',
              name: 'sats',
              symbol: 's'
            }
          },
          ethereum: {
            ETH: {
              multiplier: '1000000000000000',
              name: 'mETH',
              symbol: 'mΞ'
            }
          }
        },
        customTokens: []
      }
    },
    core: {
      account: {
        currencyConfig: {
          bitcoin: makeFakeCurrencyConfig(btcCurrencyInfo),
          ethereum: makeFakeCurrencyConfig(ethCurrencyInfo, {
            '1985365e9f78359a9B6AD760e32412f4a445E862': {
              currencyCode: 'TKN',
              displayName: 'Token',
              denominations: [
                {
                  name: 'TKN',
                  multiplier:
                    '10000000000000000000000000000000000000000000000000'
                }
              ],
              networkLocation: {
                contractAddress: '0x1985365e9f78359a9B6AD760e32412f4a445E862'
              }
            }
          })
        }
      }
    }
  }

  const input = [
    {
      pluginId: 'bitcoin',
      currencyCode: 'BTC',
      tokenId: null
    },
    {
      pluginId: 'ethereum',
      currencyCode: 'ETH',
      tokenId: null
    },
    {
      pluginId: 'ethereum',
      currencyCode: 'TKN',
      tokenId: '1985365e9f78359a9B6AD760e32412f4a445E862'
    }
  ] as const
  const output = [
    {
      multiplier: '1',
      name: 'sats',
      symbol: 's'
    },
    {
      multiplier: '1000000000000000',
      name: 'mETH',
      symbol: 'mΞ'
    },
    {
      multiplier: '10000000000000000000000000000000000000000000000000',
      name: 'TKN'
    }
  ]
  input.forEach((currency, index) => {
    test(`Display Denomination of ${currency.currencyCode}`, function () {
      const currencyConfig =
        state.core.account.currencyConfig[currency.pluginId]
      expect(
        selectDisplayDenom(
          state as any,
          currencyConfig as any,
          currency.tokenId
        )
      ).toMatchObject(output[index])
    })
  })
})

describe('zerosAfterDecimal', function () {
  const tests = {
    title: 'Zeros after decimal place of',
    input: ['0.00036270', '128372', '12392.0123', '123.456'],
    output: [3, 0, 1, 0]
  }
  const { title, input, output } = tests

  input.forEach((amount, index) => {
    test(`${title} ${amount}`, function () {
      expect(zerosAfterDecimal(amount)).toBe(output[index])
    })
  })
})

describe('roundUpToLeastSignificant', function () {
  const tests = {
    title: 'Rounded up to least significant digit of',
    input: ['123.4567', '0.0001239', '123'],
    output: ['123.4568', '0.000124', '123']
  }
  const { title, input, output } = tests

  input.forEach((amount, index) => {
    test(`${title} ${amount}`, function () {
      expect(roundUpToLeastSignificant(amount)).toBe(output[index])
    })
  })
})

describe('roundedFee', function () {
  const tests = {
    title: 'Truncate and rounded up to least significant digit of',
    input: [
      {
        amount: '1234567',
        decimalPlacesBeyondLeadingZeros: 2,
        multiplier: '1000000000000'
      },
      {
        amount: '548735948753',
        decimalPlacesBeyondLeadingZeros: 4,
        multiplier: '1000'
      },
      {
        amount: '92837289000037373',
        decimalPlacesBeyondLeadingZeros: 1,
        multiplier: '1000000000000000000'
      },
      {
        amount: '',
        decimalPlacesBeyondLeadingZeros: 12,
        multiplier: '1000000000'
      }
    ],
    output: ['0.0000013 ', '548735948.753 ', '0.1 ', '']
  }
  const { title, input, output } = tests

  input.forEach((obj, index) => {
    const { amount, decimalPlacesBeyondLeadingZeros, multiplier } = obj
    test(`${title} ${amount}`, function () {
      expect(
        roundedFee(amount, decimalPlacesBeyondLeadingZeros, multiplier)
      ).toBe(output[index])
    })
  })
})

describe('convertTransactionFeeToDisplayFee', () => {
  const [eth, milliEth] = ethCurrencyInfo.denominations
  const ethUsdRate = {
    current: 2000,
    yesterday: 2000,
    yesterdayTimestamp: 0,
    expiration: 0
  }
  const exchangeRates: GuiExchangeRates = {
    crypto: {
      ethereum: {
        '': {
          'iso:USD': ethUsdRate,
          'iso:EUR': { ...ethUsdRate, current: 1000 }
        }
      }
    },
    fiat: {}
  }

  /** The fee shown, with ether at $2,000, so $1 is 500000000000000 wei. */
  const displayFee = (
    fees: Pick<EdgeTransaction, 'networkFee' | 'parentNetworkFee'>,
    isoFiatCurrencyCode: string = 'iso:USD'
  ): ReturnType<typeof convertTransactionFeeToDisplayFee> => {
    const transaction: EdgeTransaction = {
      blockHeight: 0,
      currencyCode: 'ETH',
      date: 0,
      isSend: true,
      memos: [],
      nativeAmount: '0',
      networkFees: [],
      ourReceiveAddresses: [],
      signedTx: '',
      tokenId: null,
      txid: '',
      walletId: '',
      ...fees
    }
    return convertTransactionFeeToDisplayFee(
      'ethereum',
      null,
      isoFiatCurrencyCode,
      exchangeRates,
      transaction,
      milliEth,
      eth
    )
  }

  test.each([
    ['$2.999', '1499500000000000', '3.00'],
    ['$0.009', '4500000000000', '0.01'],
    ['half a cent', '2500000000000', '0.01'],
    ['$0.004', '2000000000000', '0.00'],
    ['$1.234', '617000000000000', '1.23'],
    ['$3', '1500000000000000', '3.00'],
    ['$0.10', '50000000000000', '0.10']
  ])('rounds a fee of %s to the nearest cent', (_, networkFee, fiatAmount) => {
    expect(displayFee({ networkFee }).fiatAmount).toBe(fiatAmount)
  })

  test('shows the parent fee of a token send', () => {
    const fee = displayFee({
      networkFee: '0',
      parentNetworkFee: '617000000000000'
    })
    expect(fee.fiatAmount).toBe('1.23')
    expect(fee.nativeCryptoAmount).toBe('617000000000000')
  })

  test('shows no decimals for a fee of zero', () => {
    const fee = displayFee({ networkFee: '0' })
    expect(fee.fiatAmount).toBe('0')
    expect(fee.cryptoAmount).toBe('0')
    expect(fee.nativeCryptoAmount).toBe('0')
  })

  test.each([
    ['$1.999', '999500000000000', '0.9995', undefined],
    ['$2.002', '1001000000000000', '1.001', feeStyle.warning],
    ['$5.002', '2501000000000000', '2.501', feeStyle.danger]
  ])(
    'keeps the crypto amount and colour of a fee of %s',
    (_, networkFee, cryptoAmount, fiatStyle) => {
      const fee = displayFee({ networkFee })
      expect(fee.cryptoAmount).toBe(cryptoAmount)
      expect(fee.nativeCryptoAmount).toBe(networkFee)
      expect(fee.fiatStyle).toBe(fiatStyle)
    }
  )

  test('rounds in the chosen fiat, but picks the colour in dollars', () => {
    // €1.499, which is $2.998:
    const fee = displayFee({ networkFee: '1499000000000000' }, 'iso:EUR')
    expect(fee.fiatAmount).toBe('1.50')
    expect(fee.fiatStyle).toBe(feeStyle.warning)
  })

  test('picks the colour from the fee before it is rounded', () => {
    const fee = displayFee({ networkFee: '999500000000000' })
    expect(fee.fiatAmount).toBe('2.00')
    expect(fee.fiatStyle).toBeUndefined()
  })
})
