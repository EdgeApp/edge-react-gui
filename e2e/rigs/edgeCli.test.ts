import { describe, expect, it } from '@jest/globals'

import { CheckpointFailure } from '../core/result'
import { type FakeCliAnswer, makeCliContext } from '../test/fakeCli'
import { inTurn, makeFakeClock } from '../test/fakeClock'
import {
  cliWaitForWalletName,
  cliWalletChanges,
  PEER_POLL_MS,
  PEER_SYNC_MS
} from './edgeCli'

const json = (value: unknown): FakeCliAnswer => ({
  code: 0,
  stdout: JSON.stringify(value)
})

describe('cliWalletChanges', () => {
  it('sends each change with its flags, and answers the new wallet id', async () => {
    const { ctx, calls } = makeCliContext(([command]) =>
      json(
        command === 'create-currency-wallet'
          ? { walletId: 'id+/=', name: 'Peer Wallet' }
          : { ok: true }
      )
    )
    const peer = cliWalletChanges(ctx)
    expect(await peer.create('wallet:bitcoin', 'Peer Wallet')).toBe('id+/=')
    await peer.rename('id+/=', 'Peer Renamed')
    await peer.archive('id+/=')
    expect(calls).toEqual([
      [
        'create-currency-wallet',
        '--wallet-type=wallet:bitcoin',
        '--name=Peer Wallet'
      ],
      ['rename-wallet', '--wallet-id=id+/=', '--name=Peer Renamed'],
      ['change-wallet-states', '--wallet-id=id+/=', '--archived=true']
    ])
  })

  it('fails as any failed call does', async () => {
    const { ctx } = makeCliContext(() => ({
      code: 1,
      // As the CLI prints it:
      stderr: JSON.stringify(
        {
          error: {
            code: 'WALLET_NOT_FOUND',
            message: 'No such wallet',
            status: 404
          }
        },
        null,
        2
      )
    }))
    const peer = cliWalletChanges(ctx)
    await expect(peer.create('wallet:bitcoin', 'A')).rejects.toThrow(
      new CheckpointFailure(
        'edge-cli create-currency-wallet exited 1: WALLET_NOT_FOUND: No such wallet'
      )
    )
    await expect(peer.rename('id', 'A')).rejects.toThrow(
      /^edge-cli rename-wallet exited 1/
    )
    await expect(peer.archive('id')).rejects.toThrow(
      /^edge-cli change-wallet-states exited 1/
    )
  })
})

describe('cliWaitForWalletName', () => {
  const walletCtx = (lists: string[][]): ReturnType<typeof makeCliContext> => {
    const next = inTurn(lists)
    return makeCliContext(([command]) =>
      json(
        command === 'wait-for-all-wallets'
          ? { unloadedWallets: [] }
          : { currencyWallets: next().map(name => ({ name })) }
      )
    )
  }

  it('answers once a later look lists the name', async () => {
    const { ctx, calls } = walletCtx([['Old'], ['Old'], ['New']])
    const { clock, sleeps } = makeFakeClock()
    await cliWaitForWalletName(ctx, 'New', clock)
    expect(sleeps).toEqual([PEER_POLL_MS, PEER_POLL_MS])
    expect(
      calls.filter(([command]) => command === 'currency-wallets')
    ).toHaveLength(3)
  })

  it('fails at its deadline, naming the wallet and the last list', async () => {
    const { ctx } = walletCtx([['Old'], ['Old', 'Newer']])
    const { clock, sleeps } = makeFakeClock()
    const error = await cliWaitForWalletName(ctx, 'New', clock).catch(
      (error: unknown) => error
    )
    expect(error).toBeInstanceOf(CheckpointFailure)
    expect((error as Error).message).toBe(
      'edge-cli lists no wallet named New within 90 s: it last listed ["Old","Newer"]'
    )
    expect(sleeps).toHaveLength(PEER_SYNC_MS / PEER_POLL_MS)
  })
})
