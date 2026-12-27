import { describe, expect, it, jest } from '@jest/globals'
import type { EdgeTokenId, EdgeTransaction } from 'edge-core-js'

import { makeFakeActivationWallet } from '../../util/fake/fakeActivationWallet'
import { emptyTransaction } from '../../util/migrationFees'
import {
  makeSweepTransactions,
  type SweepTransaction
} from '../../util/sweepTransactions'

type SweepWallet = Parameters<typeof makeSweepTransactions>[0]['wallet']

const sweep = async (
  wallet: SweepWallet,
  tokenIds: EdgeTokenId[]
): Promise<{
  errors: Map<EdgeTokenId, unknown>
  results: Map<EdgeTokenId, SweepTransaction>
}> => {
  const errors = new Map<EdgeTokenId, unknown>()
  const results = new Map<EdgeTokenId, SweepTransaction>()
  await makeSweepTransactions({
    wallet,
    publicAddress: 'receiver',
    tokenIds,
    onError: (tokenId, error) => errors.set(tokenId, error),
    onTransaction: (tokenId, result) => results.set(tokenId, result)
  })
  return { errors, results }
}

const getAmounts = (
  results: Map<EdgeTokenId, SweepTransaction>
): Array<[EdgeTokenId, string]> =>
  [...results].map(([tokenId, { transaction }]) => [
    tokenId,
    transaction.nativeAmount
  ])

describe('makeSweepTransactions', () => {
  it('leaves the activation fee in the dollar token that pays it', async () => {
    const { wallet } = makeFakeActivationWallet({
      balances: [
        [null, '5000'],
        ['usdc', '1000'],
        ['usdt', '700']
      ],
      dollarTokenIds: ['usdc', 'usdt']
    })
    const { errors, results } = await sweep(wallet, ['usdc', 'usdt', null])
    expect(errors.size).toBe(0)
    expect(getAmounts(results)).toEqual([
      ['usdc', '-1000'],
      ['usdt', '-600'],
      [null, '-5000']
    ])
    expect([...results.values()].map(result => result.rowFee)).toEqual([
      { tokenId: 'usdt', nativeAmount: '100' },
      { tokenId: null, nativeAmount: '0' },
      { tokenId: null, nativeAmount: '0' }
    ])
  })

  it('does not reserve the fee twice for a lone dollar token', async () => {
    const { wallet } = makeFakeActivationWallet({
      balances: [
        ['purr', '30'],
        ['usdc', '1000']
      ],
      dollarTokenIds: ['usdc']
    })
    const { results } = await sweep(wallet, ['purr', 'usdc'])
    expect(getAmounts(results)).toEqual([
      ['purr', '-30'],
      ['usdc', '-900']
    ])
  })

  it('fails only the mainnet asset when it has no balance', async () => {
    const { wallet } = makeFakeActivationWallet({
      balances: [['usdc', '1000']],
      dollarTokenIds: ['usdc']
    })
    const { errors, results } = await sweep(wallet, ['usdc', null])
    expect(getAmounts(results)).toEqual([['usdc', '-900']])
    expect([...errors.keys()]).toEqual([null])
  })

  it('takes earlier mainnet fees off the mainnet send', async () => {
    const pendingCounts: number[] = []
    const wallet: SweepWallet = {
      balanceMap: new Map([
        [null, '1000'],
        ['token', '50']
      ]),
      getMaxSpendable: async ({ pendingTxs = [], tokenId }) => {
        pendingCounts.push(pendingTxs.length)
        return tokenId == null ? '993' : '50'
      },
      makeSpend: async ({ spendTargets, tokenId }) => {
        const transaction: EdgeTransaction = {
          blockHeight: 0,
          currencyCode: '',
          date: 0,
          isSend: true,
          memos: [],
          nativeAmount: `-${spendTargets[0].nativeAmount}`,
          networkFee: tokenId == null ? '7' : '0',
          networkFees: [],
          ourReceiveAddresses: [],
          parentNetworkFee: tokenId == null ? undefined : '7',
          signedTx: '',
          tokenId,
          txid: '',
          walletId: ''
        }
        return transaction
      }
    }
    const { results } = await sweep(wallet, ['token', null])
    expect(getAmounts(results)).toEqual([
      ['token', '-50'],
      [null, '-986']
    ])
    expect(pendingCounts).toEqual([0, 1])
  })

  it('charges nothing for a send that failed', async () => {
    const wallet: SweepWallet = {
      balanceMap: new Map([
        [null, '500'],
        ['costly', '50'],
        ['token', '50']
      ]),
      getMaxSpendable: async ({ tokenId }) => (tokenId == null ? '500' : '50'),
      makeSpend: async ({ pendingTxs = [], spendTargets, tokenId }) => {
        pendingCounts.push(pendingTxs.length)
        return {
          ...emptyTransaction,
          nativeAmount: `-${spendTargets[0].nativeAmount}`,
          networkFees: [
            { tokenId: null, nativeAmount: tokenId === 'costly' ? '900' : '7' }
          ],
          tokenId
        }
      }
    }
    const pendingCounts: number[] = []
    const { errors, results } = await sweep(wallet, ['costly', 'token', null])
    expect([...errors.keys()]).toEqual(['costly'])
    expect(getAmounts(results)).toEqual([
      ['token', '-50'],
      [null, '-493']
    ])
    expect(pendingCounts).toEqual([0, 0, 1])
  })

  it('looks up every token at once', async () => {
    const lookups: EdgeTokenId[] = []
    const { wallet } = makeFakeActivationWallet({
      balances: [
        ['purr', '30'],
        ['usdc', '1000']
      ],
      dollarTokenIds: ['usdc']
    })
    const { errors } = await sweep(
      {
        ...wallet,
        getMaxSpendable: async spendInfo => {
          lookups.push(spendInfo.tokenId)
          return await wallet.getMaxSpendable(spendInfo)
        },
        makeSpend: async () => {
          throw new Error(`Lookups: ${lookups.join()}`)
        }
      },
      ['purr', 'usdc']
    )
    expect(String(errors.get('purr'))).toBe('Error: Lookups: purr,usdc')
  })

  it('fails only the token whose lookup fails early', async () => {
    const unhandled = jest.fn()
    process.on('unhandledRejection', unhandled)
    const { wallet } = makeFakeActivationWallet({
      balances: [
        ['purr', '30'],
        ['usdc', '1000']
      ],
      dollarTokenIds: ['usdc']
    })
    const { errors, results } = await sweep(
      {
        ...wallet,
        getMaxSpendable: async spendInfo => {
          if (spendInfo.tokenId === 'usdc') throw new Error('Lookup failed')
          return await wallet.getMaxSpendable(spendInfo)
        },
        makeSpend: async spendInfo => {
          // The other lookup has failed by now:
          await new Promise(resolve => {
            jest
              .requireActual<{
                setImmediate: (f: (x: unknown) => void) => void
              }>('timers')
              .setImmediate(resolve)
          })
          return await wallet.makeSpend(spendInfo)
        }
      },
      ['purr', 'usdc']
    )
    process.off('unhandledRejection', unhandled)
    expect(unhandled).not.toHaveBeenCalled()
    expect(getAmounts(results)).toEqual([['purr', '-30']])
    expect([...errors]).toEqual([['usdc', new Error('Lookup failed')]])
  })
})
