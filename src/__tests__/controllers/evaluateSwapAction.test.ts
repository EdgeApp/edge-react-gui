import { describe, expect, it, jest } from '@jest/globals'
import type {
  EdgeCurrencyWallet,
  EdgeSwapRequest,
  EdgeTokenId,
  EdgeTransaction
} from 'edge-core-js'

import { evaluateAction } from '../../controllers/action-queue/runtime/evaluateAction'
import type { ExecutionContext } from '../../controllers/action-queue/types'
import { CryptoAmount } from '../../util/CryptoAmount'
import { makeFakeCurrencyConfig } from '../../util/fake/fakeCurrencyConfig'
import { ethCurrencyInfo } from '../../util/fake/fakeEthInfo'
import { logEvent } from '../../util/tracking'

jest.mock('../../util/tracking', () => ({
  logEvent: jest.fn(() => 'log-event-action')
}))

const CUSTOM_TOKEN_ID = 'custom-token'
const TOKEN_ID = 'a0b86991c6218b36c1d19d4a2e9eb0ce3606eb48'

const currencyConfig = makeFakeCurrencyConfig(ethCurrencyInfo, {
  [TOKEN_ID]: {
    currencyCode: 'USDC',
    denominations: [{ name: 'USDC', multiplier: '1000000' }],
    displayName: 'USD Coin',
    networkLocation: {}
  }
})
const wallet = {
  id: 'wallet-id',
  balanceMap: new Map([
    [TOKEN_ID, '5'],
    [CUSTOM_TOKEN_ID, '5']
  ]),
  currencyConfig,
  currencyInfo: ethCurrencyInfo
} as unknown as EdgeCurrencyWallet

interface SwapTokens {
  fromTokenId: EdgeTokenId
  toTokenId: EdgeTokenId
}

const etherToToken: SwapTokens = { fromTokenId: null, toTokenId: TOKEN_ID }

/** Executes a loan's swap, of ether to a token by default. */
const executeSwap = async (
  swapData: Partial<EdgeTransaction['swapData']>,
  tokens: SwapTokens = etherToToken
): Promise<{ dispatch: jest.Mock; output: Promise<unknown> }> => {
  const dispatch = jest.fn()
  const context = {
    account: {
      waitForCurrencyWallet: async () => wallet,
      fetchSwapQuote: async (request: EdgeSwapRequest) => ({
        request,
        pluginId: 'swapPlugin',
        fromNativeAmount: '1000',
        toNativeAmount: '2000',
        networkFee: { nativeAmount: '1', tokenId: null },
        approve: async () => ({
          orderId: 'order-id',
          transaction: { swapData }
        })
      })
    },
    dispatch
  } as unknown as ExecutionContext

  const action = await evaluateAction(
    context,
    {
      programId: 'program-id',
      actionOp: {
        type: 'swap',
        ...tokens,
        fromWalletId: 'wallet-id',
        nativeAmount: '1000',
        toWalletId: 'wallet-id',
        amountFor: 'from'
      }
    },
    {
      clientId: 'client-id',
      programId: 'program-id',
      effective: false,
      executing: false,
      lastExecutionTime: 0,
      nextExecutionTime: 0
    }
  )
  return { dispatch, output: action.execute() }
}

describe('evaluateAction swap', () => {
  it('logs a loan swap as a conversion', async () => {
    const { dispatch, output } = await executeSwap({
      payoutAddress: '0xpayout',
      payoutNativeAmount: '2000'
    })
    expect(await output).toMatchObject({
      effect: { address: '0xpayout', aboveAmount: '1805' }
    })
    expect(dispatch.mock.calls).toEqual([['log-event-action']])
    expect(logEvent).toHaveBeenLastCalledWith(
      'Exchange_Shift_Success',
      {
        conversionValues: {
          conversionType: 'swap',
          destAmount: new CryptoAmount({
            nativeAmount: '2000',
            tokenId: TOKEN_ID,
            currencyConfig
          }),
          sourceAmount: new CryptoAmount({
            nativeAmount: '1000',
            tokenId: null,
            currencyConfig
          }),
          isBuiltInAsset: true,
          orderId: 'order-id',
          swapProviderId: 'swapPlugin'
        }
      },
      { ignoreLinkPromo: true }
    )
  })

  it.each([
    ['from', { fromTokenId: CUSTOM_TOKEN_ID, toTokenId: TOKEN_ID }],
    ['to', { fromTokenId: null, toTokenId: CUSTOM_TOKEN_ID }]
  ])('marks a swap %s a custom token', async (_side, tokens) => {
    const { output } = await executeSwap(undefined, tokens)
    await expect(output).rejects.toThrow('Expected swapData')
    expect(logEvent).toHaveBeenLastCalledWith(
      'Exchange_Shift_Success',
      {
        conversionValues: expect.objectContaining({ isBuiltInAsset: false })
      },
      { ignoreLinkPromo: true }
    )
  })

  it('logs a sent swap that the loan cannot follow', async () => {
    const { dispatch, output } = await executeSwap(undefined)
    await expect(output).rejects.toThrow('Expected swapData')
    expect(dispatch).toHaveBeenCalledTimes(1)
  })
})
