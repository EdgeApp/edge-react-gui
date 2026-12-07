import { describe, expect, it } from '@jest/globals'
import type { EdgeAccount } from 'edge-core-js'

import type { ProviderToken } from '../../../plugins/gui/fiatProviderTypes'
import {
  addMoonpayToken,
  getMoonpayTokenContract,
  resolveMoonpayAsset
} from '../../../plugins/ramps/moonpay/moonpayAssetUtils'
import {
  asMoonpayCurrency,
  type MoonpayCurrency
} from '../../../plugins/ramps/moonpay/moonpayRampTypes'

const POL_ETHEREUM_CONTRACT = '0x455e53CBB86018Ac2B8092FdCd39d8444aFFC3F6'
const POL_ETHEREUM_TOKEN_ID = '455e53cbb86018ac2b8092fdcd39d8444affc3f6'
const POLYGON_NATIVE_CONTRACT = '0x0000000000000000000000000000000000001010'
const BURN_ADDRESS = '0x0000000000000000000000000000000000000000'

// Only the parts of an account the resolver reads:
const fakeAccount = {
  currencyConfig: {
    ethereum: {
      allTokens: {
        [POL_ETHEREUM_TOKEN_ID]: {
          networkLocation: {
            contractAddress: POL_ETHEREUM_CONTRACT.toLowerCase()
          }
        }
      }
    },
    polygon: { allTokens: {} }
  }
} as unknown as EdgeAccount

describe('getMoonpayTokenContract', () => {
  it('treats a missing contract as native', () => {
    expect(
      getMoonpayTokenContract({ contractAddress: null, networkCode: 'polygon' })
    ).toBe(null)
  })

  it('treats the burn address as native', () => {
    expect(
      getMoonpayTokenContract({
        contractAddress: BURN_ADDRESS,
        networkCode: 'polygon'
      })
    ).toBe(null)
  })

  it('treats the Polygon precompile as native on Polygon', () => {
    expect(
      getMoonpayTokenContract({
        contractAddress: POLYGON_NATIVE_CONTRACT,
        networkCode: 'polygon'
      })
    ).toBe(null)
  })

  it('keeps the Polygon precompile as a token on other networks', () => {
    expect(
      getMoonpayTokenContract({
        contractAddress: POLYGON_NATIVE_CONTRACT,
        networkCode: 'ethereum'
      })
    ).toBe(POLYGON_NATIVE_CONTRACT)
  })

  it('returns token contracts unchanged', () => {
    expect(
      getMoonpayTokenContract({
        contractAddress: POL_ETHEREUM_CONTRACT,
        networkCode: 'ethereum'
      })
    ).toBe(POL_ETHEREUM_CONTRACT)
  })
})

describe('resolveMoonpayAsset', () => {
  it('resolves matic_polygon to native Polygon', () => {
    expect(
      resolveMoonpayAsset(fakeAccount, {
        contractAddress: POLYGON_NATIVE_CONTRACT,
        networkCode: 'polygon'
      })
    ).toEqual({ pluginId: 'polygon', tokenId: null })
  })

  it('resolves pol_polygon to native Polygon', () => {
    expect(
      resolveMoonpayAsset(fakeAccount, {
        contractAddress: null,
        networkCode: 'polygon'
      })
    ).toEqual({ pluginId: 'polygon', tokenId: null })
  })

  it('resolves the Ethereum POL token by contract', () => {
    expect(
      resolveMoonpayAsset(fakeAccount, {
        contractAddress: POL_ETHEREUM_CONTRACT,
        networkCode: 'ethereum'
      })
    ).toEqual({ pluginId: 'ethereum', tokenId: POL_ETHEREUM_TOKEN_ID })
  })

  it('skips a token Edge does not know', () => {
    expect(
      resolveMoonpayAsset(fakeAccount, {
        contractAddress: '0x7D1AfA7B718fb893dB30A3aBc0Cfc608AaCfeBB0',
        networkCode: 'ethereum'
      })
    ).toBe(undefined)
  })
})

const makeCurrency = (code: string, isSuspended: boolean): MoonpayCurrency =>
  asMoonpayCurrency({
    type: 'crypto',
    code,
    name: code,
    maxAmount: null,
    minAmount: null,
    maxBuyAmount: null,
    minBuyAmount: null,
    metadata: { contractAddress: null, networkCode: 'polygon' },
    isSuspended
  })

/** The MoonPay codes a list of provider tokens ended up with. */
const codesOf = (tokens: ProviderToken[]): string[] =>
  tokens.map(token => (token.otherInfo as MoonpayCurrency).code)

describe('addMoonpayToken', () => {
  it('keeps an active code over a suspended one that comes later', () => {
    const tokens: ProviderToken[] = []
    addMoonpayToken(null, makeCurrency('pol_polygon', false), tokens)
    addMoonpayToken(null, makeCurrency('matic_polygon', true), tokens)
    expect(codesOf(tokens)).toEqual(['pol_polygon'])
  })

  it('replaces a suspended code with an active one that comes later', () => {
    const tokens: ProviderToken[] = []
    addMoonpayToken(null, makeCurrency('matic_polygon', true), tokens)
    addMoonpayToken(null, makeCurrency('pol_polygon', false), tokens)
    expect(codesOf(tokens)).toEqual(['pol_polygon'])
  })

  it('takes the later of two active codes', () => {
    const tokens: ProviderToken[] = []
    addMoonpayToken(null, makeCurrency('pol_polygon', false), tokens)
    addMoonpayToken(null, makeCurrency('matic_polygon', false), tokens)
    expect(codesOf(tokens)).toEqual(['matic_polygon'])
  })

  it('adds a suspended code when nothing else names the asset', () => {
    const tokens: ProviderToken[] = []
    addMoonpayToken(null, makeCurrency('matic_polygon', true), tokens)
    expect(codesOf(tokens)).toEqual(['matic_polygon'])
  })

  it('keeps different assets apart', () => {
    const tokens: ProviderToken[] = []
    addMoonpayToken(null, makeCurrency('pol_polygon', false), tokens)
    addMoonpayToken('usdc', makeCurrency('usdc_polygon', true), tokens)
    expect(codesOf(tokens)).toEqual(['pol_polygon', 'usdc_polygon'])
  })
})
