import { describe, expect, it } from '@jest/globals'

import { CheckpointFailure } from '../core/result'
import { makeCliContext } from '../test/fakeCli'
import { makeFakeClock } from '../test/fakeClock'
import { balanceText, cliSyncedBalance, shownAmount } from './balances'
import { PEER_POLL_MS } from './edgeCli'

const WALLET_ID = 'wallet-1'

/** A made-up amount, to prove that no failure quotes one. */
const AMOUNT = '1234.5000'

const ok = (answer: object): { code: number; stdout: string } => ({
  code: 0,
  stdout: JSON.stringify(answer)
})

/**
 * A CLI whose wallet has synced to each of `ratios` in turn, then stays at
 * the last, and whose `balance-map` answers `balances`.
 */
function cliOf(
  ratios: Array<number | undefined>,
  balances: object[]
): ReturnType<typeof makeCliContext> {
  let look = 0
  return makeCliContext(([command]) => {
    if (command === 'currency-wallets') {
      const totalRatio = ratios[Math.min(look++, ratios.length - 1)]
      return ok({
        currencyWallets: [
          { walletId: 'another', syncStatus: { totalRatio: 1 } },
          {
            walletId: WALLET_ID,
            syncStatus: totalRatio == null ? undefined : { totalRatio }
          }
        ]
      })
    }
    if (command === 'balance-map') return ok({ balances })
    return { code: 1, stderr: `no ${command}` }
  })
}

describe('shownAmount', () => {
  it.each([
    ['0', '0'],
    ['0.000', '0'],
    ['0.369074', '0.369074'],
    ['1.50', '1.5'],
    ['999', '999'],
    ['1000', '1,000'],
    ['1234.5000', '1,234.5'],
    ['1234567.8900', '1,234,567.89'],
    ['100200300', '100,200,300'],
    // The decimals are never grouped:
    ['0.00012345', '0.00012345']
  ])('writes %s as %s', (displayAmount, shown) => {
    expect(shownAmount(displayAmount)).toBe(shown)
  })
})

describe('balanceText', () => {
  it('is the whole text, so that 0 BTC is not found in 10 BTC', () => {
    const { text = '' } = balanceText('0.000', 'BTC')
    expect(new RegExp(text).test('0 BTC')).toBe(true)
    expect(new RegExp(text).test('10 BTC')).toBe(false)
    expect(new RegExp(text).test('0 BTC ')).toBe(false)
  })

  it('writes the amount as the app does', () => {
    const { text = '' } = balanceText('1234.5000', 'FIRO')
    expect(new RegExp(text).test('1,234.5 FIRO')).toBe(true)
    expect(new RegExp(text).test('1234.5000 FIRO')).toBe(false)
  })
})

describe('cliSyncedBalance', () => {
  it("answers the chain's own coin once the wallet has synced", async () => {
    const { clock, sleeps } = makeFakeClock()
    const { ctx, calls } = cliOf(
      [undefined, 0.4, 1],
      [
        { tokenId: 'a-token', displayAmount: '7' },
        { tokenId: null, displayAmount: AMOUNT }
      ]
    )
    expect(await cliSyncedBalance(ctx, WALLET_ID, clock)).toBe(AMOUNT)
    expect(sleeps).toEqual([PEER_POLL_MS, PEER_POLL_MS])
    expect(calls).toEqual([
      ['currency-wallets'],
      ['currency-wallets'],
      ['currency-wallets'],
      ['balance-map', `--wallet-id=${WALLET_ID}`]
    ])
  })

  it('fails with how far the wallet synced, and reads no balance', async () => {
    const { clock } = makeFakeClock()
    const { ctx, calls } = cliOf(
      [0.1, 0.429],
      [{ tokenId: null, displayAmount: AMOUNT }]
    )
    const error = await cliSyncedBalance(ctx, WALLET_ID, clock, 30000).catch(
      (error: unknown) => error
    )
    expect(error).toBeInstanceOf(CheckpointFailure)
    expect((error as Error).message).toBe(
      "edge-cli's wallet synced 42% of the way within 30 s"
    )
    expect(calls.every(([command]) => command === 'currency-wallets')).toBe(
      true
    )
  })

  it('takes a wallet the CLI does not list as not synced', async () => {
    const { clock } = makeFakeClock()
    const { ctx } = cliOf([1], [{ tokenId: null, displayAmount: AMOUNT }])
    const error = await cliSyncedBalance(ctx, 'unlisted', clock, 30000).catch(
      (error: unknown) => error
    )
    expect(error).toBeInstanceOf(CheckpointFailure)
    expect((error as Error).message).toContain('synced 0% of the way')
  })

  it.each([
    ['only tokens', [{ tokenId: 'a-token', displayAmount: AMOUNT }]],
    ['no amount for the coin', [{ tokenId: null, displayAmount: null }]],
    ['nothing', []]
  ])('fails when the CLI lists %s, quoting no amount', async (_, balances) => {
    const { clock } = makeFakeClock()
    const { ctx } = cliOf([1], balances)
    const error = await cliSyncedBalance(ctx, WALLET_ID, clock).catch(
      (error: unknown) => error
    )
    expect(error).toBeInstanceOf(CheckpointFailure)
    expect((error as Error).message).toBe(
      "edge-cli balance-map listed no balance of the chain's own coin"
    )
    expect(String(error)).not.toContain(AMOUNT)
  })
})
