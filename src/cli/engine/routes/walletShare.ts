/**
 * Account-to-account wallet sharing over the login lobby.
 *
 * One account publishes a link, the other scans it, and the sharer's keys
 * travel through the lobby encrypted to the recipient. Each wallet carries its
 * own mode, so a single share can hand over one wallet watch-only and another
 * with full spend authority.
 */
import { asArray, asObject, asOptional, asString } from 'cleaners'
import type { EdgeAccount, EdgeWalletShareSpec } from 'edge-core-js'

import { doc } from '../doc'
import { engineError } from '../errors'
import { route } from '../route'
import {
  asBodyNumber,
  asOk,
  asPendingWalletShare,
  asWalletShareSpec
} from '../schemas'
import { getAccount } from './helpers'

const LOBBY_ID_DOC =
  'From the QR code, or the last path segment of a ' +
  '`https://deep.edge.app/request-wallets/<lobbyId>` link.'

const TIMEOUT_DOC =
  'How long the login server is asked to keep the lobby open, in seconds. ' +
  'Defaults to 10 minutes. The server keeps every lobby for at least a day, ' +
  'so end one sooner with `cancel-wallet-share`.'

const WALLETS_DOC =
  'The wallets to share, each with its own mode, as JSON: ' +
  '`[{"walletId":"…","mode":"spend"}]`.'

const DISPLAY_NAME_DOC =
  'A human-readable identity for this account, shown to the other party so ' +
  'they know who they are dealing with. Arbitrary - it need not be a real ' +
  'name. It rides in the `name` parameter of the link this call publishes, ' +
  'so it reaches the person scanning the QR and never the login server.\n\n' +
  'Supply it on every call. It is never filled in from `local-settings`, ' +
  'whose `nickname` is a stored value this command does not read.'

const WALLET_TYPE_DOC =
  'Ask for wallets of this type only, such as `wallet:ethereum`. A type no ' +
  'currency uses, such as `secrets-vault`, asks for storage wallets, which ' +
  'the account keeps the keys of without opening them. The link only says ' +
  'that the request has details (`details=1`), and the other device gets the ' +
  'type encrypted.'

const SENT_NAME_DOC =
  'A human-readable identity for this account, sent to the other party ' +
  'encrypted alongside the wallets.'

const COUNTERPARTY_NAME_DOC =
  "The other party's name, as read from the `name` parameter of the link " +
  "being answered. Recorded in each wallet's sharing history. A name that " +
  'arrives over the wire wins.'

/** Match the core lobby default (10 minutes). */
const DEFAULT_SHARE_TTL_MS = 10 * 60 * 1000

type PendingWalletShare = Awaited<ReturnType<EdgeAccount['requestWalletShare']>>

export interface ShareRecord {
  shareId: string
  sessionId: string
  pending: PendingWalletShare
  createdAt: number
  unwatchState?: () => void
}

const shareById = new Map<string, ShareRecord>()

/** Whatever the share threw, reduced to something a JSON client can read. */
function errorText(error: unknown): string {
  if (error instanceof Error) return error.message
  if (typeof error === 'string') return error
  return JSON.stringify(error) ?? 'Unknown error'
}

/** A pending share as JSON: the live core object reduced to scalars. */
export function shareSummary(
  record: ShareRecord,
  expiresAt?: string
): Record<string, unknown> {
  const { pending } = record
  const { error } = pending
  return {
    objectId: record.shareId,
    shareId: record.shareId,
    kind: 'pendingWalletShare',
    expiresAt: expiresAt ?? null,
    lobbyId: pending.id,
    uri: pending.uri,
    state: pending.state,
    counterpartyName: pending.counterpartyName ?? null,
    sharedWallets: pending.sharedWallets ?? null,
    receivedWalletIds: pending.receivedWalletIds ?? null,
    error: error == null ? null : errorText(error)
  }
}

function getShare(shareId: string, sessionId: string): ShareRecord {
  const record = shareById.get(shareId)
  if (record == null) {
    throw engineError(
      'PENDING_SHARE_NOT_FOUND',
      `No pending wallet share: ${shareId}`,
      404
    )
  }
  if (record.sessionId !== sessionId) {
    throw engineError(
      'OBJECT_SESSION_MISMATCH',
      'Pending wallet share belongs to a different session',
      403
    )
  }
  return record
}

/**
 * Holds a pending share so later calls can find it by handle, and cancels the
 * lobby if nobody claims it before the handle expires.
 */
function trackPending(
  ctx: { params: Record<string, string>; state: any },
  pending: PendingWalletShare,
  ttlMs: number = DEFAULT_SHARE_TTL_MS
): { record: ShareRecord; expiresAt: string } {
  const record: ShareRecord = {
    shareId: '',
    sessionId: ctx.params.sessionId,
    pending,
    createdAt: Date.now()
  }
  const handle = ctx.state.objects.create({
    kind: 'pendingWalletShare',
    prefix: 'share_',
    value: record,
    sessionId: ctx.params.sessionId,
    ttlMs,
    onExpire: async (value: ShareRecord) => {
      try {
        value.unwatchState?.()
      } catch {
        // best effort
      }
      shareById.delete(value.shareId)
      try {
        await value.pending.cancelRequest()
      } catch {
        // best effort
      }
    }
  })
  record.shareId = handle.objectId
  shareById.set(handle.objectId, record)
  record.unwatchState = pending.watch('state', () => {
    // State is read on poll; nothing to cache here.
  })
  return { record, expiresAt: handle.expiresAt }
}

function ttlFor(timeout: number | undefined): number {
  return timeout == null
    ? DEFAULT_SHARE_TTL_MS
    : Math.max(timeout * 1000, DEFAULT_SHARE_TTL_MS)
}

/**
 * Ask another account for wallets.
 *
 * Publishes a lobby and returns the link to show as a QR code. The other
 * device scans it and picks which of its wallets to send, so this side chooses
 * nothing — poll the handle until `state` is `done` to see what arrived.
 */
export const requestWalletShare = route({
  core: 'account.requestWalletShare',
  method: 'POST',
  path: '/account/{sessionId}/request-wallet-share',
  cli: { command: 'request-wallet-share' },
  body: asObject({
    displayName: asOptional(doc(asString, DISPLAY_NAME_DOC)),
    walletType: asOptional(doc(asString, WALLET_TYPE_DOC)),
    timeout: asOptional(doc(asBodyNumber, TIMEOUT_DOC))
  }).withRest,
  returns: asPendingWalletShare,
  errors: ['NETWORK_ERROR'],

  async handler(ctx) {
    const { displayName, timeout, walletType } = ctx.body
    const pending = await getAccount(ctx).requestWalletShare({
      displayName,
      timeout,
      walletType
    })
    const { record, expiresAt } = trackPending(ctx, pending, ttlFor(timeout))
    return shareSummary(record, expiresAt)
  }
})

/**
 * Offer wallets to another account.
 *
 * The mirror of `request-wallet-share`: this side picks the wallets and their
 * modes up front, then publishes a link for the recipient to scan. The keys
 * only move once they accept.
 *
 * @note View-only is refused for currencies that need a private key to sync
 *   (Monero, Zcash, Zano, Pirate Chain, FIO). Share those with `spend` or not
 *   at all.
 */
export const offerWalletShare = route({
  core: 'account.offerWalletShare',
  method: 'POST',
  path: '/account/{sessionId}/offer-wallet-share',
  cli: { command: 'offer-wallet-share' },
  body: asObject({
    wallets: doc(asArray(asWalletShareSpec), WALLETS_DOC),
    displayName: asOptional(doc(asString, DISPLAY_NAME_DOC)),
    timeout: asOptional(doc(asBodyNumber, TIMEOUT_DOC))
  }).withRest,
  returns: asPendingWalletShare,
  errors: ['BAD_REQUEST', 'NETWORK_ERROR'],

  async handler(ctx) {
    const { wallets, displayName, timeout } = ctx.body
    if (wallets.length === 0) {
      throw engineError('BAD_REQUEST', 'Must share at least one wallet', 400)
    }
    const pending = await getAccount(ctx).offerWalletShare(
      wallets as EdgeWalletShareSpec[],
      { displayName, timeout }
    )
    const { record, expiresAt } = trackPending(ctx, pending, ttlFor(timeout))
    return shareSummary(record, expiresAt)
  }
})

/**
 * Send wallets to an account that asked for them.
 *
 * Answers a `request-wallets` lobby. This is where the sharer decides both
 * which wallets go and what the recipient may do with each one, so it is the
 * point where spend authority is granted. It cannot be taken back.
 *
 * @note This cannot answer a link with `details=1`, which asks for one type of
 *   wallet. Its lobby takes no wallets, so answer it with the Edge app.
 * @note View-only is refused for currencies that need a private key to sync
 *   (Monero, Zcash, Zano, Pirate Chain, FIO).
 */
export const approveWalletShare = route({
  core: 'account.approveWalletShare',
  method: 'POST',
  path: '/account/{sessionId}/approve-wallet-share',
  cli: { command: 'approve-wallet-share', positional: 'lobbyId' },
  body: asObject({
    lobbyId: doc(asString, LOBBY_ID_DOC),
    wallets: doc(asArray(asWalletShareSpec), WALLETS_DOC),
    displayName: asOptional(doc(asString, SENT_NAME_DOC)),
    counterpartyName: asOptional(doc(asString, COUNTERPARTY_NAME_DOC))
  }).withRest,
  returns: asOk,
  errors: ['BAD_REQUEST', 'NETWORK_ERROR'],

  async handler(ctx) {
    const { lobbyId, wallets, displayName, counterpartyName } = ctx.body
    if (wallets.length === 0) {
      throw engineError('BAD_REQUEST', 'Must share at least one wallet', 400)
    }
    await getAccount(ctx).approveWalletShare(
      lobbyId,
      wallets as EdgeWalletShareSpec[],
      { displayName, counterpartyName }
    )
    return { ok: true }
  }
})

/**
 * Take wallets from an account that offered them.
 *
 * Answers a `share-wallets` lobby. The offering side already chose the wallets
 * and their modes, so there is nothing to pick here — poll the handle until
 * `state` is `done`.
 */
export const acceptWalletShare = route({
  core: 'account.acceptWalletShare',
  method: 'POST',
  path: '/account/{sessionId}/accept-wallet-share',
  cli: { command: 'accept-wallet-share', positional: 'lobbyId' },
  body: asObject({
    lobbyId: doc(
      asString,
      'From the QR code, or the last path segment of a ' +
        '`https://deep.edge.app/share-wallets/<lobbyId>` link.'
    ),
    displayName: asOptional(doc(asString, SENT_NAME_DOC)),
    counterpartyName: asOptional(doc(asString, COUNTERPARTY_NAME_DOC)),
    timeout: asOptional(doc(asBodyNumber, TIMEOUT_DOC))
  }).withRest,
  returns: asPendingWalletShare,
  errors: ['BAD_REQUEST', 'NETWORK_ERROR'],

  async handler(ctx) {
    const { lobbyId, displayName, counterpartyName, timeout } = ctx.body
    const pending = await getAccount(ctx).acceptWalletShare(lobbyId, {
      displayName,
      counterpartyName,
      timeout
    })
    const { record, expiresAt } = trackPending(ctx, pending, ttlFor(timeout))
    return shareSummary(record, expiresAt)
  }
})

/**
 * Check how far a wallet share has got.
 *
 * @coreNote Engine state for an in-flight share; core exposes it as an
 *   `EdgePendingWalletShare` object rather than a call.
 */
export const pollWalletShare = route({
  core: null,
  method: 'GET',
  path: '/account/{sessionId}/pending-wallet-share',
  cli: { command: 'poll-wallet-share', positional: 'shareId' },
  returns: asPendingWalletShare,
  errors: [
    'PENDING_SHARE_NOT_FOUND',
    'OBJECT_SESSION_MISMATCH',
    'OBJECT_EXPIRED'
  ],

  handler(ctx) {
    const { shareId, sessionId } = ctx.params
    let expiresAt: string | undefined
    try {
      const handle = ctx.state.objects.get<ShareRecord>(
        shareId,
        'pendingWalletShare'
      )
      if (handle.sessionId != null && handle.sessionId !== sessionId) {
        throw engineError(
          'OBJECT_SESSION_MISMATCH',
          'Pending wallet share belongs to a different session',
          403
        )
      }
      expiresAt = ctx.state.objects.toInfo(handle).expiresAt
    } catch (error: unknown) {
      const code =
        error instanceof Error && 'code' in error
          ? (error as { code: string }).code
          : ''
      if (code === 'OBJECT_EXPIRED') {
        shareById.delete(shareId)
        throw error
      }
      if (code === 'OBJECT_SESSION_MISMATCH') throw error
      // Otherwise fall through; getShare reports PENDING_SHARE_NOT_FOUND.
    }
    return shareSummary(getShare(shareId, sessionId), expiresAt)
  }
})

/**
 * Cancel a wallet share before it completes.
 *
 * A request, or an offer this side is accepting, can no longer be answered. A
 * cancelled offer's link still opens on the other device, but no wallet
 * arrives. Keys already delivered are not recalled, and nothing can do that.
 * Cancelling a share that has already ended does nothing.
 */
export const cancelWalletShare = route({
  core: 'EdgePendingWalletShare.cancelRequest',
  method: 'POST',
  path: '/account/{sessionId}/cancel-wallet-share',
  cli: { command: 'cancel-wallet-share', positional: 'shareId' },
  returns: asOk,
  errors: [
    'PENDING_SHARE_NOT_FOUND',
    'OBJECT_SESSION_MISMATCH',
    'NETWORK_ERROR'
  ],

  async handler(ctx) {
    const record = getShare(ctx.params.shareId, ctx.params.sessionId)
    const { state } = record.pending
    try {
      // Core refuses to cancel a share that has already ended:
      if (state !== 'done' && state !== 'error' && state !== 'closed') {
        await record.pending.cancelRequest()
      }
    } finally {
      // Dropping the handle cancels once more. The share has ended by now, so
      // core refuses that, and `onExpire` ignores it:
      await ctx.state.objects.delete(record.shareId)
    }
    return { ok: true }
  }
})
