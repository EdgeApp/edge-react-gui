import { describe, expect, it } from '@jest/globals'

import { edgeLoginLinkOf } from '../core/appLinks'
import { CheckpointFailure, HarnessError } from '../core/result'
import { type FakeCliAnswer, makeCliContext } from '../test/fakeCli'
import { inTurn, makeFakeClock } from '../test/fakeClock'
import {
  cliAccountInfo,
  cliApproveVoucher,
  cliCancelEdgeLogin,
  cliEdgeLoginHeld,
  cliEnable2fa,
  cliNewestTxid,
  cliPublicAddress,
  cliReceiveAddress,
  cliRecoveryKey,
  cliRejectVoucher,
  cliRequestEdgeLogin,
  cliSaveTxMetadata,
  cliSessionCount,
  cliSignIn,
  cliSignInRefused,
  cliSignInWithPin,
  cliTxNotesByNewLogins,
  cliWaitForDuressLogin,
  cliWaitForEdgeLogin,
  cliWaitForTransactions,
  cliWaitForVoucher,
  cliWaitForWalletName,
  cliWalletChanges,
  cliWalletSync,
  EDGE_LOGIN_HOLD_MS,
  lockIdOf,
  PEER_POLL_MS,
  PEER_RELOGIN_MS,
  PEER_RELOGIN_PAUSE_MS,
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
      ['wallet-sync', '--wallet-id=id+/='],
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

  it("quotes nothing of a new wallet's sync that failed", async () => {
    const { ctx } = makeCliContext(([command]) =>
      command === 'wallet-sync'
        ? {
            code: 1,
            stderr:
              '{"error":{"code":"SYNC","message":"its words","status":500}}'
          }
        : json({ walletId: 'id' })
    )
    const error: unknown = await cliWalletChanges(ctx)
      .create('wallet:bitcoin', 'A')
      .catch((error: unknown) => error)
    expect(String(error)).toMatch(/edge-cli wallet-sync exited 1/)
    expect(String(error)).not.toContain('its words')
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

/** An `account-info` answer, as the engine gives it, with `fields` over it. */
const accountInfo = (
  fields: Record<string, unknown> = {}
): Record<string, unknown> => ({
  username: 'e2e-user',
  sessionId: 'sess_1',
  rootLoginId: 'root',
  loginMethod: 'password',
  edgeLogin: false,
  isDuressAccount: false,
  canDuressLogin: false,
  recoveryKey: null,
  otpEnabled: false,
  ...fields
})

describe('cliAccountInfo', () => {
  it('answers who the session is, cleaned of the rest', async () => {
    const { ctx, calls } = makeCliContext(() =>
      json(accountInfo({ loginMethod: 'edge' }))
    )
    expect(await cliAccountInfo(ctx)).toEqual({
      username: 'e2e-user',
      loginMethod: 'edge',
      isDuressAccount: false,
      canDuressLogin: false,
      recoveryKey: null
    })
    expect(calls).toEqual([['account-info']])
  })

  it('takes a light account, which has no username', async () => {
    const { ctx } = makeCliContext(() =>
      json(accountInfo({ username: undefined }))
    )
    expect((await cliAccountInfo(ctx)).username).toBeUndefined()
  })

  it('fails on a missing field, or a login method the engine has none of', async () => {
    for (const [fields, field] of [
      [{ canDuressLogin: undefined }, 'canDuressLogin'],
      [{ loginMethod: 'qr' }, 'loginMethod']
    ] as const) {
      const { ctx } = makeCliContext(() => json(accountInfo(fields)))
      await expect(cliAccountInfo(ctx)).rejects.toThrow(
        new RegExp(
          `^edge-cli account-info answered an unexpected shape: .*${field}`
        )
      )
    }
  })
})

describe('cliSessionCount', () => {
  it('counts the sessions the engine lists', async () => {
    const sessions = inTurn([[], [{ sessionId: 'sess_1…' }]])
    const { ctx, calls } = makeCliContext(() => json(sessions()))
    expect(await cliSessionCount(ctx)).toBe(0)
    expect(await cliSessionCount(ctx)).toBe(1)
    expect(calls).toEqual([['engine-sessions'], ['engine-sessions']])
  })
})

describe('Edge login', () => {
  const LOBBY = '7pVvZ3Ksd2Nq'
  const pendingLogin = (
    fields: Record<string, unknown> = {}
  ): Record<string, unknown> => ({
    objectId: 'pending_1',
    pendingId: 'pending_1',
    kind: 'pendingLogin',
    expiresAt: null,
    lobbyId: LOBBY,
    uri: edgeLoginLinkOf(LOBBY),
    state: 'pending',
    username: null,
    session: null,
    error: null,
    ...fields
  })
  /** A session of `username`, as the engine's `asSession` declares one. */
  const session = (username: string): Record<string, unknown> => ({
    sessionId: 'sess_1',
    username,
    rootLoginId: 'root',
    loginMethod: 'edge',
    autoLogoutSeconds: 3600,
    autoLogoutRead: true,
    expiresAt: null,
    lastActivityAt: '2026-12-22T00:00:00.000Z',
    createdAt: '2026-12-22T00:00:00.000Z'
  })
  const done = (username: string): Record<string, unknown> =>
    pendingLogin({ state: 'done', username, session: session(username) })
  const pollCtx = (
    looks: Array<Record<string, unknown>>
  ): ReturnType<typeof makeCliContext> => {
    const next = inTurn(looks)
    return makeCliContext(() => json(next()))
  }

  it('requests a login without waiting, and answers its id and link', async () => {
    const { ctx, calls } = pollCtx([pendingLogin()])
    expect(await cliRequestEdgeLogin(ctx)).toEqual({
      pendingId: 'pending_1',
      uri: edgeLoginLinkOf(LOBBY)
    })
    expect(calls).toEqual([['request-edge-login', '--no-wait']])
  })

  it("refuses a request that is not pending, or not the lobby's link", async () => {
    for (const [fields, said] of [
      [{ state: 'closed' }, 'answered state closed, not pending'],
      [
        { uri: edgeLoginLinkOf('other') },
        `answered the link ${edgeLoginLinkOf(
          'other'
        )}, not the lobby's ${edgeLoginLinkOf(LOBBY)}`
      ]
    ] as const) {
      const { ctx } = pollCtx([pendingLogin(fields)])
      await expect(cliRequestEdgeLogin(ctx)).rejects.toThrow(
        new CheckpointFailure(`edge-cli request-edge-login ${said}`)
      )
    }
  })

  it("waits for a later done, with the account's session", async () => {
    const { ctx, calls } = pollCtx([
      pendingLogin(),
      pendingLogin({ state: 'started' }),
      done('e2e-user')
    ])
    const { clock, sleeps } = makeFakeClock()
    await cliWaitForEdgeLogin(ctx, 'pending_1', 'e2e-user', clock)
    expect(sleeps).toEqual([PEER_POLL_MS, PEER_POLL_MS])
    expect(calls).toEqual(Array(3).fill(['poll-edge-login', 'pending_1']))
  })

  it('waits while done has no session yet', async () => {
    const { ctx } = pollCtx([pendingLogin({ state: 'done' }), done('e2e-user')])
    const { clock, sleeps } = makeFakeClock()
    await cliWaitForEdgeLogin(ctx, 'pending_1', 'e2e-user', clock)
    expect(sleeps).toEqual([PEER_POLL_MS])
  })

  it('fails at once on error, closed, or a failed session', async () => {
    for (const [fields, said] of [
      [
        { state: 'error', error: 'Lobby expired' },
        'state error (Lobby expired)'
      ],
      [{ state: 'closed' }, 'state closed'],
      [{ state: 'done', error: 'No session' }, 'state done (No session)']
    ] as const) {
      const { ctx, calls } = pollCtx([pendingLogin(fields), done('e2e-user')])
      const { clock, sleeps } = makeFakeClock()
      await expect(
        cliWaitForEdgeLogin(ctx, 'pending_1', 'e2e-user', clock)
      ).rejects.toThrow(
        new CheckpointFailure(`edge-cli's Edge login ended in ${said}`)
      )
      expect(sleeps).toEqual([])
      expect(calls).toHaveLength(1)
    }
  })

  it('fails on a session of another account', async () => {
    const { ctx } = pollCtx([done('someone-else')])
    await expect(
      cliWaitForEdgeLogin(ctx, 'pending_1', 'e2e-user', makeFakeClock().clock)
    ).rejects.toThrow(
      new CheckpointFailure(
        "edge-cli's Edge login signed in to someone-else, not e2e-user"
      )
    )
  })

  it('fails at its deadline naming the last state', async () => {
    const { ctx } = pollCtx([pendingLogin({ state: 'started' })])
    const { clock, sleeps } = makeFakeClock()
    await expect(
      cliWaitForEdgeLogin(ctx, 'pending_1', 'e2e-user', clock)
    ).rejects.toThrow(
      new CheckpointFailure(
        "edge-cli's Edge login is not done within 90 s: it is last in state started"
      )
    )
    expect(sleeps).toHaveLength(PEER_SYNC_MS / PEER_POLL_MS)
  })

  it('holds a pending login with no session for the whole hold', async () => {
    const { ctx, calls } = pollCtx([pendingLogin()])
    const { clock, sleeps } = makeFakeClock()
    await cliEdgeLoginHeld(ctx, 'pending_1', clock)
    expect(sleeps).toHaveLength(EDGE_LOGIN_HOLD_MS / PEER_POLL_MS)
    expect(calls).toHaveLength(EDGE_LOGIN_HOLD_MS / PEER_POLL_MS + 1)
  })

  it('fails the hold at the look where the login moves on', async () => {
    for (const [moved, said] of [
      [done('e2e-user'), 'state done, with a session'],
      [pendingLogin({ state: 'started' }), 'state started'],
      [
        pendingLogin({ session: session('e2e-user') }),
        'state pending, with a session'
      ]
    ] as const) {
      const { ctx, calls } = pollCtx([pendingLogin(), pendingLogin(), moved])
      const { clock } = makeFakeClock()
      await expect(cliEdgeLoginHeld(ctx, 'pending_1', clock)).rejects.toThrow(
        new CheckpointFailure(
          `edge-cli's denied Edge login left pending: it is in ${said}`
        )
      )
      expect(calls).toHaveLength(3)
    }
  })

  it('cancels by the pending id', async () => {
    const { ctx, calls } = makeCliContext(() => json({ ok: true }))
    await cliCancelEdgeLogin(ctx, 'pending_1')
    expect(calls).toEqual([['cancel-request', 'pending_1']])
  })
})

describe('cliRecoveryKey', () => {
  const info = (recoveryKey: string | null): Record<string, unknown> =>
    accountInfo({ recoveryKey })

  it('looks again while the key is null, and answers it', async () => {
    const looks = inTurn([info(null), info(null), info('NOT-A-REAL-KEY')])
    const { ctx, calls } = makeCliContext(() => json(looks()))
    const { clock, sleeps } = makeFakeClock()
    expect(await cliRecoveryKey(ctx, clock)).toBe('NOT-A-REAL-KEY')
    expect(sleeps).toEqual([PEER_POLL_MS, PEER_POLL_MS])
    expect(calls).toEqual(Array(3).fill(['account-info']))
  })

  it('fails at its deadline without quoting any key', async () => {
    const { ctx } = makeCliContext(() => json(info(null)))
    const { clock, sleeps } = makeFakeClock()
    const error = await cliRecoveryKey(ctx, clock).catch(
      (error: unknown) => error
    )
    expect(error).toEqual(
      new CheckpointFailure(
        "edge-cli's account-info has no recovery key within 90 s"
      )
    )
    expect(sleeps).toHaveLength(PEER_SYNC_MS / PEER_POLL_MS)
  })
})

describe('cliSignInRefused', () => {
  const ACCOUNT = { username: 'e2e-user', password: 'OldPassword1234' }

  const refusedCtx = (
    answer: FakeCliAnswer
  ): ReturnType<typeof makeCliContext> => makeCliContext(() => answer)

  /** The CLI's error envelope in stderr, as it prints it. */
  const refusal = (exit: number, code: string): FakeCliAnswer => ({
    code: exit,
    stderr: JSON.stringify(
      { error: { code, message: `${code} message`, status: 401 } },
      null,
      2
    )
  })

  it('returns on the code asked, with the password only in its variable', async () => {
    const { ctx, calls, envs } = refusedCtx(refusal(3, 'PASSWORD_ERROR'))
    await cliSignInRefused(ctx, ACCOUNT, 'PASSWORD_ERROR')
    expect(calls).toEqual([['login-with-password', '--username=e2e-user']])
    expect(envs).toEqual([{ EDGE_CLI_PASSWORD: 'OldPassword1234' }])
  })

  it('makes the call cliSignIn makes', async () => {
    const refused = refusedCtx(refusal(3, 'PASSWORD_ERROR'))
    await cliSignInRefused(refused.ctx, ACCOUNT, 'PASSWORD_ERROR')
    const signedIn = refusedCtx(json({ sessionId: 'sess_1' }))
    await cliSignIn(signedIn.ctx, ACCOUNT)
    expect(signedIn.calls).toEqual(refused.calls)
    expect(signedIn.envs).toEqual(refused.envs)
  })

  it('fails when the sign-in goes through', async () => {
    const { ctx } = refusedCtx(json({ sessionId: 'sess_1' }))
    await expect(
      cliSignInRefused(ctx, ACCOUNT, 'PASSWORD_ERROR')
    ).rejects.toThrow(
      new CheckpointFailure(
        'edge-cli login-with-password signed in, where it must be refused with PASSWORD_ERROR'
      )
    )
  })

  it('fails on another code, naming it', async () => {
    for (const [answer, said] of [
      [
        refusal(3, 'OTP_REQUIRED'),
        'exited 3: OTP_REQUIRED: OTP_REQUIRED message'
      ],
      [
        refusal(5, 'USERNAME_ERROR'),
        'exited 5: USERNAME_ERROR: USERNAME_ERROR message'
      ],
      // An engine that failed mid-call is this checkout's failure:
      [
        refusal(6, 'CONNECTION_CLOSED'),
        'exited 6: CONNECTION_CLOSED: CONNECTION_CLOSED message'
      ]
    ] as const) {
      const { ctx } = refusedCtx(answer)
      await expect(
        cliSignInRefused(ctx, ACCOUNT, 'PASSWORD_ERROR')
      ).rejects.toThrow(
        new CheckpointFailure(
          `edge-cli login-with-password ${said}, not PASSWORD_ERROR`
        )
      )
    }
  })

  it("throws the harness's error for a killed call, a usage error and no answer", async () => {
    for (const [answer, said] of [
      [{ code: 1, killed: true }, 'was killed at its time limit'],
      [
        refusal(2, 'BAD_ARGS'),
        'exited 2, a usage error: BAD_ARGS: BAD_ARGS message'
      ],
      [
        refusal(6, 'NETWORK_ERROR'),
        'exited 6, a network error: NETWORK_ERROR: NETWORK_ERROR message'
      ]
    ] as const) {
      const { ctx } = refusedCtx(answer)
      const error = await cliSignInRefused(
        ctx,
        ACCOUNT,
        'PASSWORD_ERROR'
      ).catch((error: unknown) => error)
      expect(error).toBeInstanceOf(HarnessError)
      expect((error as Error).message).toBe(
        `edge-cli login-with-password ${said}`
      )
    }
  })
})

describe('cliSignInWithPin', () => {
  it('passes the PIN only in EDGE_CLI_PIN, never in the arguments', async () => {
    const { ctx, calls, envs } = makeCliContext(() =>
      json({ sessionId: 'sess_1' })
    )
    await cliSignInWithPin(ctx, 'e2e-user', '7391')
    expect(calls).toEqual([
      ['login-with-pin', '--username-or-login-id=e2e-user']
    ])
    expect(envs).toEqual([{ EDGE_CLI_PIN: '7391' }])
  })

  it('fails as any failed call does', async () => {
    const { ctx } = makeCliContext(() => ({
      code: 3,
      stderr: JSON.stringify(
        {
          error: { code: 'PASSWORD_ERROR', message: 'Invalid PIN', status: 401 }
        },
        null,
        2
      )
    }))
    await expect(cliSignInWithPin(ctx, 'e2e-user', '7391')).rejects.toThrow(
      new CheckpointFailure(
        'edge-cli login-with-pin exited 3: PASSWORD_ERROR: Invalid PIN'
      )
    )
  })
})

describe('cliWaitForDuressLogin', () => {
  const info = (canDuressLogin: boolean): Record<string, unknown> =>
    accountInfo({ canDuressLogin })

  it('looks again until the account can open its duress login', async () => {
    const looks = inTurn([info(false), info(false), info(true)])
    const { ctx, calls } = makeCliContext(() => json(looks()))
    const { clock, sleeps } = makeFakeClock()
    await cliWaitForDuressLogin(ctx, clock)
    expect(sleeps).toEqual([PEER_POLL_MS, PEER_POLL_MS])
    expect(calls).toEqual(Array(3).fill(['account-info']))
  })

  it('fails at its deadline', async () => {
    const { ctx } = makeCliContext(() => json(info(false)))
    const { clock, sleeps } = makeFakeClock()
    await expect(cliWaitForDuressLogin(ctx, clock)).rejects.toThrow(
      new CheckpointFailure(
        "edge-cli's account-info has no duress login within 90 s"
      )
    )
    expect(sleeps).toHaveLength(PEER_SYNC_MS / PEER_POLL_MS)
  })
})

describe('cliReceiveAddress', () => {
  it("answers the wallet's first address", async () => {
    const { ctx, calls } = makeCliContext(() =>
      json({
        addresses: [
          { addressType: 'segwitAddress', publicAddress: 'bc1first' },
          { addressType: 'publicAddress', publicAddress: '1second' }
        ]
      })
    )
    expect(await cliReceiveAddress(ctx, 'wallet1')).toBe('bc1first')
    expect(calls).toEqual([['get-addresses', '--wallet-id=wallet1']])
  })

  it('fails on an empty list', async () => {
    const { ctx } = makeCliContext(() => json({ addresses: [] }))
    await expect(cliReceiveAddress(ctx, 'wallet1')).rejects.toThrow(
      new CheckpointFailure(
        'edge-cli get-addresses answered no address for wallet wallet1'
      )
    )
  })
})

describe('cliPublicAddress', () => {
  it('answers the one the app gives out, wherever it is listed', async () => {
    const first = { addressType: 'segwitAddress', publicAddress: 'bc1first' }
    const own = { addressType: 'publicAddress', publicAddress: '1second' }
    const { ctx } = makeCliContext(() => json({ addresses: [first, own] }))
    expect(await cliPublicAddress(ctx, 'wallet1')).toBe('1second')
    const other = makeCliContext(() => json({ addresses: [first] }))
    expect(await cliPublicAddress(other.ctx, 'wallet1')).toBe('bc1first')
    const none = makeCliContext(() => json({ addresses: [] }))
    await expect(cliPublicAddress(none.ctx, 'wallet1')).rejects.toThrow(
      /answered no address for wallet wallet1/
    )
  })
})

const TXID = 'f4184fc596403b9d638783cf57adfe4c75c605f6356fbc91338530e9831e9e16'
/** A transaction as `get-transactions` lists it, address and all. */
const listed = (txid: string, notes?: string): object => ({
  txid,
  nativeAmount: '-1000',
  ourReceiveAddresses: ['bc1qouraddress'],
  metadata: notes == null ? undefined : { name: 'Payee', notes }
})

describe('cliWaitForTransactions', () => {
  it('stops at the first count that reaches the stored one', async () => {
    const counts = inTurn([0, 3, 7, 9])
    const { ctx, calls } = makeCliContext(() =>
      json({ numTransactions: counts() })
    )
    const { clock, sleeps } = makeFakeClock()
    expect(await cliWaitForTransactions(ctx, 'wallet1', 7, clock)).toBe(7)
    expect(calls).toEqual(
      Array(3).fill(['get-num-transactions', '--wallet-id=wallet1'])
    )
    expect(sleeps).toEqual([PEER_POLL_MS, PEER_POLL_MS])
  })

  it('fails at its deadline naming the count it saw last', async () => {
    const { ctx } = makeCliContext(() => json({ numTransactions: 4 }))
    const { clock } = makeFakeClock()
    await expect(
      cliWaitForTransactions(ctx, 'wallet1', 7, clock)
    ).rejects.toThrow(
      new CheckpointFailure(
        `edge-cli's wallet knows of 4 transactions within ${
          PEER_SYNC_MS / 1000
        } s, not the 7 it held`
      )
    )
  })
})

describe('cliNewestTxid', () => {
  it('reads the txid of the newest with --limit=1', async () => {
    const { ctx, calls } = makeCliContext(() =>
      json({ transactions: [listed(TXID)], total: 7 })
    )
    expect(await cliNewestTxid(ctx, 'wallet1')).toBe(TXID)
    expect(calls).toEqual([
      ['get-transactions', '--wallet-id=wallet1', '--limit=1']
    ])
  })

  it('fails on an empty list', async () => {
    const { ctx } = makeCliContext(() => json({ transactions: [], total: 0 }))
    await expect(cliNewestTxid(ctx, 'wallet1')).rejects.toThrow(
      new CheckpointFailure(
        'edge-cli get-transactions listed no transaction for the wallet'
      )
    )
  })
})

describe('cliSaveTxMetadata', () => {
  it('sends the metadata as one JSON field', async () => {
    const { ctx, calls } = makeCliContext(() => json({ ok: true }))
    const metadata = {
      name: 'E2E Peer Payee',
      category: 'Expense:E2E Peer',
      notes: 'Peer note'
    }
    await cliSaveTxMetadata(ctx, 'wallet1', TXID, metadata)
    expect(calls).toEqual([
      [
        'save-tx-metadata',
        '--wallet-id=wallet1',
        `--txid=${TXID}`,
        `--metadata=${JSON.stringify(metadata)}`
      ]
    ])
  })
})

/** How a rig reads one transaction: by its txid, never by being the newest. */
const BY_TXID = [
  'get-transactions',
  '--wallet-id=wallet1',
  `--search-string=${TXID}`,
  '--spam-threshold=0'
]

describe('a call on a standing wallet', () => {
  it('fails naming only the command, its exit and error code, never what the CLI said', async () => {
    const { ctx } = makeCliContext(() => ({
      code: 1,
      stderr: JSON.stringify({
        error: {
          code: 'UNKNOWN_ERROR',
          message: `Setting metatdata for missing tx ${TXID}`,
          status: 500
        }
      })
    }))
    const error = await cliSaveTxMetadata(ctx, 'wallet1', TXID, {
      notes: 'Peer note'
    }).catch((error: unknown) => error)
    expect(error).toEqual(
      new CheckpointFailure('edge-cli save-tx-metadata exited 1: UNKNOWN_ERROR')
    )
    expect((error as Error).message).not.toContain(TXID.slice(0, 12))
  })

  it('fails at once on notes of another shape', async () => {
    const { ctx } = makeCliContext(() =>
      json({ transactions: [{ txid: TXID, metadata: { notes: 7 } }] })
    )
    await expect(cliNewestTxid(ctx, 'wallet1')).rejects.toThrow(
      /^edge-cli get-transactions answered an unexpected shape: /
    )
  })
})

describe('cliWalletSync', () => {
  it('syncs the one wallet by its id', async () => {
    const { ctx, calls } = makeCliContext(() => json({}))
    await cliWalletSync(ctx, 'wallet1')
    expect(calls).toEqual([['wallet-sync', '--wallet-id=wallet1']])
  })
})

describe('cliTxNotesByNewLogins', () => {
  const ACCOUNT = { username: 'peer-user', password: 'peer-pass' }
  const WALLET = { walletId: 'wallet1', txid: TXID, transactions: 2 }

  /**
   * A peer whose transaction gets the note at the given login, and, with
   * `incoming`, a newer one ahead of it in the list from the first. Its
   * session is signed in at the start, and, as the CLI's is, signed out by
   * `logout` and by nothing else; `logout` without one is a usage error.
   * `refused` answers a login in place of signing in.
   */
  function peer(
    notesAt: number,
    incoming = false,
    countAt: (login: number) => number = () => 2,
    refused: (login: number) => FakeCliAnswer | undefined = () => undefined
  ): {
    ctx: ReturnType<typeof makeCliContext>['ctx']
    calls: string[][]
  } {
    let logins = 0
    let signedIn = true
    return makeCliContext(([command]) => {
      if (command === 'logout') {
        if (!signedIn) return { code: 2, stderr: 'Please log in first' }
        signedIn = false
      }
      if (command === 'login-with-password') {
        const refusal = refused(++logins)
        if (refusal != null) return refusal
        signedIn = true
      }
      if (command === 'wait-for-all-wallets')
        return json({ unloadedWallets: [] })
      if (command === 'currency-wallets')
        return json({ currencyWallets: [{ name: 'Standing' }] })
      if (command === 'get-num-transactions')
        return json({ numTransactions: countAt(logins) })
      if (command === 'get-transactions')
        return json({
          transactions: [
            ...(incoming ? [listed('b'.repeat(64), 'Their note')] : []),
            listed(TXID, logins >= notesAt ? 'Phone note' : 'Peer note')
          ]
        })
      return json({})
    })
  }

  it('logs in anew, loads, syncs and reads, until a login has the note', async () => {
    const { ctx, calls } = peer(2)
    const { clock, sleeps } = makeFakeClock()
    await cliTxNotesByNewLogins(ctx, ACCOUNT, WALLET, 'Phone note', { clock })
    const commands = calls.map(([command]) => command)
    const one = [
      'logout',
      'login-with-password',
      'wait-for-all-wallets',
      'currency-wallets',
      'get-num-transactions',
      'wallet-sync',
      'get-transactions'
    ]
    expect(commands).toEqual([...one, ...one])
    expect(sleeps).toEqual([PEER_RELOGIN_PAUSE_MS])
    expect(calls.filter(([command]) => command === 'get-transactions')).toEqual(
      [BY_TXID, BY_TXID]
    )
  })

  it('finds the note behind a newer incoming transaction', async () => {
    const { ctx } = peer(1, true)
    const { clock } = makeFakeClock()
    await cliTxNotesByNewLogins(ctx, ACCOUNT, WALLET, 'Phone note', { clock })
  })

  it("fails at its limit with what the last login read, quoting only a scenario's note", async () => {
    const { ctx, calls } = peer(Infinity)
    const { clock } = makeFakeClock()
    const error = await cliTxNotesByNewLogins(
      ctx,
      ACCOUNT,
      WALLET,
      'Phone note',
      {
        clock,
        quotable: ['Peer note']
      }
    ).catch((error: unknown) => error)
    const logins = calls.filter(
      ([command]) => command === 'login-with-password'
    )
    expect(logins.length).toBeGreaterThan(2)
    expect(error).toEqual(
      new CheckpointFailure(
        `edge-cli's transaction does not have the notes "Phone note" after ${
          logins.length
        } new logins in ${
          PEER_RELOGIN_MS / 1000
        } s: it has the notes "Peer note"`
      )
    )
    expect((error as Error).message).not.toContain(TXID)
  })

  it('counts a login whose history never loads as one more try, and goes on', async () => {
    const { ctx, calls } = peer(2, false, login => (login === 1 ? 1 : 2))
    const { clock } = makeFakeClock()
    await cliTxNotesByNewLogins(ctx, ACCOUNT, WALLET, 'Phone note', { clock })
    expect(
      calls.filter(([command]) => command === 'login-with-password')
    ).toHaveLength(2)
  })

  it('gives each try only the time left, and fails with the time that passed and how the last try failed', async () => {
    const { ctx, calls } = peer(Infinity, false, () => 1)
    const { clock } = makeFakeClock()
    const started = clock.now()
    const error = await cliTxNotesByNewLogins(
      ctx,
      ACCOUNT,
      WALLET,
      'Phone note',
      { clock }
    ).catch((error: unknown) => error)
    // The first try's history wait takes its whole 90 s, the second only
    // the 80 s left after the pause:
    expect(
      calls.filter(([command]) => command === 'login-with-password')
    ).toHaveLength(2)
    expect(clock.now() - started).toBe(PEER_RELOGIN_MS)
    expect(error).toEqual(
      new CheckpointFailure(
        `edge-cli's transaction does not have the notes "Phone note" after 2 new logins in ${
          PEER_RELOGIN_MS / 1000
        } s: new login 2 failed: edge-cli's wallet knows of 1 transactions within 80 s, not the 2 it held`
      )
    )
  })

  it('signs in again after a refused sign-in, with no logout the CLI would refuse', async () => {
    const { ctx, calls } = peer(2, false, undefined, login =>
      login === 1
        ? {
            code: 3,
            stderr: JSON.stringify({
              error: {
                code: 'PASSWORD_ERROR',
                message: 'Invalid password',
                status: 401
              }
            })
          }
        : undefined
    )
    const { clock, sleeps } = makeFakeClock()
    await cliTxNotesByNewLogins(ctx, ACCOUNT, WALLET, 'Phone note', { clock })
    const commands = calls.map(([command]) => command)
    expect(commands.slice(0, 3)).toEqual([
      'logout',
      'login-with-password',
      'login-with-password'
    ])
    expect(commands.filter(command => command === 'logout')).toHaveLength(1)
    expect(sleeps).toEqual([PEER_RELOGIN_PAUSE_MS])
  })

  it('reports a sign-in refused to the last as how the last try failed', async () => {
    const { ctx, calls } = peer(1, false, undefined, () => ({
      code: 3,
      stderr: JSON.stringify({
        error: {
          code: 'PASSWORD_ERROR',
          message: 'Invalid password',
          status: 401
        }
      })
    }))
    const { clock } = makeFakeClock()
    const error = await cliTxNotesByNewLogins(
      ctx,
      ACCOUNT,
      WALLET,
      'Phone note',
      { clock }
    ).catch((error: unknown) => error)
    const logins = calls.filter(
      ([command]) => command === 'login-with-password'
    ).length
    expect(error).toBeInstanceOf(CheckpointFailure)
    expect((error as Error).message).toBe(
      `edge-cli's transaction does not have the notes "Phone note" after ${logins} new logins in ${
        PEER_RELOGIN_MS / 1000
      } s: new login ${logins} failed: edge-cli login-with-password exited 3: PASSWORD_ERROR: Invalid password`
    )
    expect(calls.filter(([command]) => command === 'logout')).toHaveLength(1)
  })

  it("throws the harness's failure at once, with no pause and no second login", async () => {
    const { ctx, calls } = peer(2, false, undefined, () => ({
      code: 2,
      stderr: 'Unknown option --username'
    }))
    const { clock, sleeps } = makeFakeClock()
    const error = await cliTxNotesByNewLogins(
      ctx,
      ACCOUNT,
      WALLET,
      'Phone note',
      { clock }
    ).catch((error: unknown) => error)
    expect(error).toEqual(
      new HarnessError(
        'edge-cli login-with-password exited 2, a usage error: Unknown option --username'
      )
    )
    expect(
      calls.filter(([command]) => command === 'login-with-password')
    ).toHaveLength(1)
    expect(sleeps).toEqual([])
  })

  it('says only "other notes" for a note it was not told it may quote', async () => {
    const { ctx } = peer(Infinity)
    const { clock } = makeFakeClock()
    const error = await cliTxNotesByNewLogins(
      ctx,
      ACCOUNT,
      WALLET,
      'Phone note',
      { clock }
    ).catch((error: unknown) => error)
    expect((error as Error).message).toMatch(/it has other notes$/)
    expect((error as Error).message).not.toContain('Peer note')
  })
})
