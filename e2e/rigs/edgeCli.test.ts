import { describe, expect, it } from '@jest/globals'

import { CheckpointFailure } from '../core/result'
import { type FakeCliAnswer, makeCliContext } from '../test/fakeCli'
import { inTurn, makeFakeClock } from '../test/fakeClock'
import {
  cliApproveVoucher,
  cliEnable2fa,
  cliRejectVoucher,
  cliWaitForVoucher,
  cliWaitForWalletName,
  cliWalletChanges,
  lockIdOf,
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

describe('vouchers', () => {
  // Base64 ids whose first four bytes are 1a2b4c5e and fbff0001:
  const WANTED = 'GitMXn8='
  const OTHER = '+/8AAX8='
  const ACTIVATES = '2026-12-27T00:00:00.000Z'

  const voucherCtx = (lists: string[][]): ReturnType<typeof makeCliContext> => {
    const next = inTurn(lists)
    return makeCliContext(([command]) =>
      json(
        command === 'pending-vouchers'
          ? {
              pendingVouchers: next().map(voucherId => ({
                voucherId,
                activates: ACTIVATES
              }))
            }
          : { ok: true }
      )
    )
  }
  const commands = (calls: string[][]): string[] =>
    calls.map(([command]) => command)

  it('names a voucher as the phone does, by its first 8 hex digits', () => {
    expect(lockIdOf(WANTED)).toBe('1a2b4c5e')
    expect(lockIdOf(OTHER)).toBe('fbff0001')
  })

  it('waits for the voucher with the Lock ID, among several', async () => {
    const { ctx, calls } = voucherCtx([[], [OTHER], [OTHER, WANTED]])
    const { clock, sleeps } = makeFakeClock()
    expect(await cliWaitForVoucher(ctx, '1a2b4c5e', clock)).toBe(WANTED)
    expect(sleeps).toEqual([PEER_POLL_MS, PEER_POLL_MS])
    expect(commands(calls)).toEqual(Array(3).fill('pending-vouchers'))
  })

  it('approves and rejects by the whole id', async () => {
    const { ctx, calls } = voucherCtx([[OTHER, WANTED]])
    await cliApproveVoucher(ctx, '1a2b4c5e')
    await cliRejectVoucher(ctx, 'fbff0001')
    expect(calls).toEqual([
      ['pending-vouchers'],
      ['approve-voucher', `--voucher-id=${WANTED}`],
      ['pending-vouchers'],
      ['reject-voucher', `--voucher-id=${OTHER}`]
    ])
  })

  it('refuses a voucher with no approval date', async () => {
    const { ctx, calls } = makeCliContext(() =>
      json({ pendingVouchers: [{ voucherId: WANTED }] })
    )
    await expect(cliApproveVoucher(ctx, '1a2b4c5e')).rejects.toThrow(
      /^edge-cli pending-vouchers answered an unexpected shape: .*activates/
    )
    expect(commands(calls)).toEqual(['pending-vouchers'])
  })

  it('refuses a voucher id that is not base64', async () => {
    const { ctx, calls } = voucherCtx([['GitM-n8=']])
    const error = await cliApproveVoucher(ctx, '1a2b4c5e').catch(
      (error: unknown) => error
    )
    expect(error).toBeInstanceOf(CheckpointFailure)
    expect((error as Error).message).toMatch(
      /^edge-cli pending-vouchers answered an unexpected shape: .*voucherId/
    )
    expect(commands(calls)).toEqual(['pending-vouchers'])
  })

  it('fails at its deadline without approving or rejecting', async () => {
    const { ctx, calls } = voucherCtx([[OTHER]])
    for (const act of [cliApproveVoucher, cliRejectVoucher]) {
      const { clock, sleeps } = makeFakeClock()
      await expect(act(ctx, '1a2b4c5e', clock)).rejects.toThrow(
        new CheckpointFailure(
          `edge-cli lists no pending voucher with the Lock ID 1a2b4c5e within 90 s: it last listed [{"voucherId":"${OTHER}","lockId":"fbff0001"}]`
        )
      )
      expect(sleeps).toHaveLength(PEER_SYNC_MS / PEER_POLL_MS)
    }
    expect(new Set(commands(calls))).toEqual(new Set(['pending-vouchers']))
  })
})

describe('cliEnable2fa', () => {
  it('answers the backup code', async () => {
    const { ctx, calls } = makeCliContext(() =>
      json({ otpKey: 'NOT-A-REAL-CODE' })
    )
    expect(await cliEnable2fa(ctx)).toBe('NOT-A-REAL-CODE')
    expect(calls).toEqual([['enable-otp']])
  })

  it('fails when 2FA is still off', async () => {
    const { ctx } = makeCliContext(() => json({ otpKey: null }))
    await expect(cliEnable2fa(ctx)).rejects.toThrow(
      /^edge-cli enable-otp answered an unexpected shape: .*otpKey/
    )
  })
})
