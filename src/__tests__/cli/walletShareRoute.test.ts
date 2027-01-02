import { beforeEach, describe, expect, it, jest } from '@jest/globals'
import { WalletShareError } from 'edge-core-js'

import { ObjectHandleStore } from '../../cli/engine/objectHandles'
import { getObject } from '../../cli/engine/routes/objects'
import {
  acceptWalletShare,
  approveWalletShare,
  cancelWalletShare,
  offerWalletShare,
  pollWalletShare,
  requestWalletShare
} from '../../cli/engine/routes/walletShare'
import helpDocs from '../../cli/generated/helpDocs.json'
import { thrown } from '../../util/fake/thrownEngineError'

/**
 * The offline suite drives these commands in another process, and against a
 * login server that always answers. This covers what each handler does with
 * the share core gives it, a failure included.
 */
describe('wallet share routes', () => {
  const wallets = [{ walletId: 'wallet-1', mode: 'spend' }]
  let account: any
  let objects: ObjectHandleStore
  let pending: any

  beforeEach(() => {
    pending = {
      id: 'lobby-1',
      uri: 'https://deep.edge.app/request-wallets/lobby-1',
      state: 'pending',
      cancelRequest: jest.fn(async () => {
        // Core refuses a second cancel, since the share is closed:
        if (pending.state !== 'pending') throw new TypeError('Closed proxy')
        pending.state = 'closed'
      }),
      watch: () => () => {}
    }
    account = {
      acceptWalletShare: jest.fn(async () => pending),
      approveWalletShare: jest.fn(async () => {}),
      offerWalletShare: jest.fn(async () => pending),
      requestWalletShare: jest.fn(async () => pending)
    }
    objects = new ObjectHandleStore()
  })

  const makeCtx = (
    body: object,
    params: Record<string, string> = {},
    sessionId = 'session-1'
  ): any => ({
    account,
    body,
    params: { sessionId, ...params },
    query: { valid: {} },
    state: {
      objects,
      logger: { info: () => {}, warn: () => {}, error: () => {} },
      sessions: { get: () => ({ account, sessionId }) },
      core: { sessions: { get: () => ({ account, sessionId }) } }
    }
  })

  const request = async (): Promise<string> => {
    const result: any = await requestWalletShare.handler(makeCtx({}))
    return result.shareId
  }

  it('requests, offers and accepts with the given names', async () => {
    const requested: any = await requestWalletShare.handler(
      makeCtx({
        displayName: 'Bob',
        timeout: 900,
        walletType: 'secrets-vault'
      })
    )
    expect(account.requestWalletShare).toHaveBeenCalledWith({
      displayName: 'Bob',
      timeout: 900,
      walletType: 'secrets-vault'
    })
    expect(requested).toMatchObject({
      kind: 'pendingWalletShare',
      lobbyId: 'lobby-1',
      state: 'pending',
      uri: pending.uri,
      error: null
    })
    // The engine waits for as long as it asked the login server to:
    const lifetime = Date.parse(requested.expiresAt) - Date.now()
    expect(lifetime).toBeGreaterThan(890000)
    expect(lifetime).toBeLessThanOrEqual(900000)

    await offerWalletShare.handler(makeCtx({ wallets, displayName: 'Alice' }))
    expect(account.offerWalletShare).toHaveBeenCalledWith(wallets, {
      displayName: 'Alice',
      timeout: undefined
    })

    await acceptWalletShare.handler(
      makeCtx({ lobbyId: 'lobby-2', counterpartyName: 'Alice' })
    )
    expect(account.acceptWalletShare).toHaveBeenCalledWith('lobby-2', {
      counterpartyName: 'Alice',
      displayName: undefined,
      timeout: undefined
    })
    await objects.clearAll()
  })

  it('waits for at least ten minutes', async () => {
    const result: any = await requestWalletShare.handler(
      makeCtx({ timeout: 5 })
    )
    const lifetime = Date.parse(result.expiresAt) - Date.now()
    expect(lifetime).toBeGreaterThan(590000)
    expect(lifetime).toBeLessThanOrEqual(600000)
    await objects.clearAll()
  })

  it('refuses a timeout that is not a time to wait', () => {
    const bodies = [
      [requestWalletShare.body, {}],
      [offerWalletShare.body, { wallets }],
      [acceptWalletShare.body, { lobbyId: 'lobby-2' }]
    ] as const
    for (const [asBody, body] of bodies) {
      expect(asBody?.({ ...body, timeout: 900 })?.timeout).toBe(900)
      for (const timeout of [0, -1, Infinity, 1e12]) {
        expect(() => asBody?.({ ...body, timeout })).toThrow()
      }
    }
  })

  it('says which links it cannot approve', () => {
    const help = helpDocs.commands['approve-wallet-share']
    expect(JSON.stringify(help)).toContain(
      'cannot answer a link with `details=1`'
    )
  })

  it('approves a request, and refuses an empty share', async () => {
    expect(
      await approveWalletShare.handler(
        makeCtx({ lobbyId: 'lobby-1', wallets, displayName: 'Alice' })
      )
    ).toEqual({ ok: true })
    expect(account.approveWalletShare).toHaveBeenCalledWith(
      'lobby-1',
      wallets,
      { counterpartyName: undefined, displayName: 'Alice' }
    )

    for (const route of [approveWalletShare, offerWalletShare]) {
      const error = await thrown(async () => {
        await route.handler(makeCtx({ lobbyId: 'lobby-1', wallets: [] }))
      })
      expect(error.code).toBe('BAD_REQUEST')
    }
    expect(account.approveWalletShare).toHaveBeenCalledTimes(1)
    expect(account.offerWalletShare).not.toHaveBeenCalled()
  })

  it('polls a share, whatever it failed with', async () => {
    const shareId = await request()
    const poll = async (sessionId?: string): Promise<any> =>
      await pollWalletShare.handler(makeCtx({}, { shareId }, sessionId))

    expect((await poll()).state).toBe('pending')
    Object.assign(pending, {
      state: 'done',
      counterpartyName: 'Alice',
      receivedWalletIds: ['wallet-1'],
      sharedWallets: wallets
    })
    expect(await poll()).toMatchObject({
      state: 'done',
      counterpartyName: 'Alice',
      receivedWalletIds: ['wallet-1'],
      sharedWallets: wallets
    })

    pending.state = 'error'
    const cases: Array<[unknown, string]> = [
      [new Error('Bad reply'), 'Bad reply'],
      ['Bad reply', 'Bad reply']
    ]
    for (const [error, text] of cases) {
      pending.error = error
      expect((await poll()).error).toBe(text)
    }

    // Another session cannot see it:
    const error = await thrown(async () => await poll('session-2'))
    expect(error.code).toBe('OBJECT_SESSION_MISMATCH')
    await objects.clearAll()
  })

  it('cancels a share once, and drops its handle', async () => {
    const shareId = await request()
    const stranger = await thrown(async () => {
      await cancelWalletShare.handler(makeCtx({}, { shareId }, 'session-2'))
    })
    expect(stranger.code).toBe('OBJECT_SESSION_MISMATCH')
    expect(pending.state).toBe('pending')

    expect(await cancelWalletShare.handler(makeCtx({}, { shareId }))).toEqual({
      ok: true
    })
    expect(pending.state).toBe('closed')

    for (const route of [cancelWalletShare, pollWalletShare]) {
      const error = await thrown(async () => {
        await route.handler(makeCtx({}, { shareId }))
      })
      expect(error.code).toBe('PENDING_SHARE_NOT_FOUND')
    }
  })

  it('keeps the code of every other refusal', async () => {
    const other = objects.create({
      kind: 'transaction',
      prefix: 'tx_',
      value: {},
      sessionId: 'session-1'
    })
    const expired = objects.create({
      kind: 'pendingWalletShare',
      prefix: 'share_',
      value: pending,
      sessionId: 'session-1',
      ttlMs: -1
    })
    for (const route of [cancelWalletShare, pollWalletShare]) {
      const error = await thrown(async () => {
        await route.handler(makeCtx({}, { shareId: other.objectId }))
      })
      expect(error.code).toBe('OBJECT_KIND_MISMATCH')
    }
    const error = await thrown(async () => {
      await pollWalletShare.handler(makeCtx({}, { shareId: expired.objectId }))
    })
    expect(error.code).toBe('OBJECT_EXPIRED')
  })

  it('answers object-get the way it answers a poll', async () => {
    const shareId = await request()
    pending.toJSON = () => {
      throw new Error('This is a live object')
    }
    const polled: any = await pollWalletShare.handler(makeCtx({}, { shareId }))
    const inspected: any = await getObject.handler(
      makeCtx({}, { objectId: shareId })
    )
    expect(inspected.value).toEqual(polled)
    expect(JSON.stringify(inspected.value)).toContain('"lobbyId":"lobby-1"')
    await objects.clearAll()
  })

  it('says so when a cancel fails', async () => {
    const shareId = await request()
    pending.cancelRequest = jest.fn(async () => {
      throw new Error('No network')
    })
    await expect(
      Promise.resolve(cancelWalletShare.handler(makeCtx({}, { shareId })))
    ).rejects.toThrow('No network')
    const error = await thrown(async () => {
      await pollWalletShare.handler(makeCtx({}, { shareId }))
    })
    expect(error.code).toBe('PENDING_SHARE_NOT_FOUND')
  })

  it('follows a share to its end when a cancel comes too late', async () => {
    const shareId = await request()
    pending.state = 'started'
    pending.cancelRequest = jest.fn(async () => {
      throw new WalletShareError('closed')
    })
    const cancel = async (): Promise<unknown> =>
      await cancelWalletShare.handler(makeCtx({}, { shareId }))
    const poll = async (): Promise<unknown> =>
      await pollWalletShare.handler(makeCtx({}, { shareId }))

    expect(await cancel()).toEqual({ ok: true })
    expect(pending.cancelRequest).toHaveBeenCalledTimes(1)
    expect(await poll()).toMatchObject({ state: 'started' })

    // Another cancel does not hide what arrived either:
    Object.assign(pending, { state: 'done', receivedWalletIds: ['wallet-1'] })
    expect(await cancel()).toEqual({ ok: true })
    expect(await poll()).toMatchObject({
      state: 'done',
      receivedWalletIds: ['wallet-1']
    })
    await objects.clearAll()
  })

  it('has nothing to cancel once a share has ended', async () => {
    for (const state of ['done', 'error', 'closed']) {
      pending.state = 'pending'
      const shareId = await request()
      let sent = 0
      pending.cancelRequest = async () => {
        // A closed share never reaches core's own method:
        if (pending.state === 'pending') ++sent
        else throw new TypeError('Closed proxy')
      }
      pending.state = state
      expect(await cancelWalletShare.handler(makeCtx({}, { shareId }))).toEqual(
        {
          ok: true
        }
      )
      expect(sent).toBe(0)
    }
  })

  it('cancels the share of a handle that nobody claims', async () => {
    const shareId = await request()
    await objects.delete(shareId)
    expect(pending.state).toBe('closed')
  })
})
