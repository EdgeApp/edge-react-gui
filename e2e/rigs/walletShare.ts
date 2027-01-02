import {
  asArray,
  asBoolean,
  asEither,
  asNull,
  asObject,
  asOptional,
  asString,
  asValue
} from 'cleaners'

import { appSchemeLinkOf } from '../core/appLinks'
import type { EdgeE2eContext } from '../core/context'
import {
  ELEMENT_TIMEOUT_MS,
  findInHierarchy,
  hierarchyTexts
} from '../core/device'
import { CheckpointFailure } from '../core/result'
import {
  cliErrorCode,
  cliJudge,
  cliOk,
  cliSaid,
  cliWalletSync,
  notTheProduct,
  PEER_POLL_MS
} from './edgeCli'
import { acceptScamWarning, openAppLink, SCAM_WARNING } from './links'
import { peerAddress } from './peerWallets'
import { pollUntil, type WaitClock } from './pollUntil'
import { SCANNER_OPEN } from './scan'
import { noBounds, notInHierarchy, tapFirm, whole } from './tap'
import { waitGone } from './waitGone'
import type { NamedWallet } from './walletList'
import { literal } from './walletMenu'

/**
 * Two accounts share wallets: the phone's and the CLI's. The wallets are
 * fresh and empty.
 *
 * The link that requests wallets is not a key and may be logged: the keys are
 * encrypted to the account that asked. The link that offers wallets is a
 * secret while the offer is open, since the first account to answer it gets
 * the keys. So no call here lets a failure quote what the CLI answered, and no
 * log line or failure names a link.
 */

/** The name each side gives the other. */
export const CLI_NAME = 'Bob Peer'
export const PHONE_NAME = 'Alice Phone'

/** How long a share may take, from the last tap to both sides having it. */
const SHARE_MS = 60000

/** The share screens' texts (`en_US.ts`). */
export const NICKNAME_TITLE = 'Choose a nickname to use when sharing wallets'
export const SELECT_TITLE = `Select wallets to share with ${CLI_NAME}`
export const MODE_TITLE = 'Select which wallets to share with Spending Ability'
export const CONFIRM_TITLE = `Confirm wallet sharing with ${CLI_NAME}`
export const CONFIRM_SLIDE = 'Slide to share'
export const SHARED_TITLE = `You have shared access to the following wallets with ${CLI_NAME}`
export const HISTORY_TITLE = 'Wallet sharing history'
export const SPEND = 'Spend'
export const VIEW_ONLY = 'View only'

export const RECEIVE_TITLE = `Receive wallets as ${PHONE_NAME}`
export const ACCEPT_TITLE = 'Accept shared wallets'
export const RECEIVED_TITLE = `You have received access to the following wallets from ${CLI_NAME}`
export const VIEW_ONLY_WARNING =
  'This wallet was shared as view only, so it cannot send funds.'

/** The start of the path of the link that requests wallets. */
export const REQUEST_LINK = /\brequest-wallets\//

/** The mark on the balance card of a wallet that has been shared. */
export const SHARED_PILL = { id: 'walletSharedPill' }

/** What core says of a request its owner has closed, inside a dropdown. */
const CLOSED_REQUEST = 'no longer open'
const DROPDOWN_CLOSE = { id: 'alertDropdownClose' }

export type ShareMode = 'spend' | 'viewOnly'

/** The share of a wallet, as the CLI's calls take it. */
export interface ShareSpec {
  walletId: string
  mode: ShareMode
}

const asShare = asObject({
  shareId: asString,
  lobbyId: asString,
  uri: asString,
  state: asString,
  error: asOptional(asEither(asString, asNull), null),
  receivedWalletIds: asOptional(asEither(asArray(asString), asNull), null)
})
export type PendingShare = ReturnType<typeof asShare>

const asShareRecords = asArray(
  asObject({
    name: asString,
    shareType: asValue('spend', 'viewOnly'),
    sharingDate: asString
  })
)
const asSharedWallet = asObject({
  canSign: asBoolean,
  viewOnly: asBoolean,
  sharingState: asOptional(
    asEither(
      asObject({ sharedFrom: asShareRecords, sharedWith: asShareRecords }),
      asNull
    ),
    null
  )
})

/** One line of a wallet's sharing history. */
export interface SharedAs {
  name: string
  mode: ShareMode
}

export interface CliSharedWallet {
  canSign: boolean
  viewOnly: boolean
  sharedFrom: SharedAs[]
  sharedWith: SharedAs[]
}

/** Runs a call whose answer can hold a link, which no failure then quotes. */
async function shareCall(
  ctx: EdgeE2eContext,
  args: string[]
): Promise<PendingShare> {
  return cliJudge(args, await ctx.cli(args), asShare, { withheld: true })
}

/** A wallet the scenario made, by its id, which both accounts know it by. */
export interface MadeWallet extends NamedWallet {
  walletId: string
}

/** Makes a wallet in the CLI's account, and syncs its name. */
export async function cliMakeWallet(
  ctx: EdgeE2eContext,
  pluginId: string,
  wallet: NamedWallet
): Promise<MadeWallet> {
  const { walletId } = await cliOk(
    ctx,
    [
      'create-currency-wallet',
      `--wallet-type=wallet:${pluginId}`,
      `--name=${wallet.name}`
    ],
    asObject({ walletId: asString })
  )
  await cliWalletSync(ctx, walletId)
  return { ...wallet, walletId }
}

/**
 * The CLI asks for wallets, of one type if it is given. Its link is for the
 * phone to open or scan.
 */
export async function cliRequestShare(
  ctx: EdgeE2eContext,
  walletType?: string
): Promise<PendingShare> {
  return await shareCall(ctx, [
    'request-wallet-share',
    `--display-name=${CLI_NAME}`,
    ...(walletType == null ? [] : [`--wallet-type=${walletType}`])
  ])
}

/**
 * The CLI offers wallets. Its link is a secret until the offer is over: the
 * first account to answer it gets the wallets.
 */
export async function cliOfferShare(
  ctx: EdgeE2eContext,
  wallets: ShareSpec[]
): Promise<PendingShare> {
  return await shareCall(ctx, [
    'offer-wallet-share',
    `--wallets=${JSON.stringify(wallets)}`,
    `--display-name=${CLI_NAME}`
  ])
}

/** The arguments with which the CLI answers a request, from its link. */
const approveArgs = (link: string, wallets: ShareSpec[]): string[] => [
  'approve-wallet-share',
  new URL(link).pathname.split('/').pop() ?? '',
  `--wallets=${JSON.stringify(wallets)}`,
  `--display-name=${CLI_NAME}`,
  `--counterparty-name=${PHONE_NAME}`
]

/** The CLI answers the phone's request with these wallets. */
export async function cliApproveShare(
  ctx: EdgeE2eContext,
  link: string,
  wallets: ShareSpec[]
): Promise<void> {
  const args = approveArgs(link, wallets)
  cliJudge(args, await ctx.cli(args), asObject({ ok: asValue(true) }), {
    withheld: true
  })
}

/** Fails unless the CLI is told that the phone has closed this request. */
export async function cliApproveRefused(
  ctx: EdgeE2eContext,
  link: string,
  wallets: ShareSpec[]
): Promise<void> {
  const args = approveArgs(link, wallets)
  const answer = await ctx.cli(args)
  if (answer.code !== 0 && cliSaid(answer).includes(CLOSED_REQUEST)) return
  // Throws for a call that failed in any other way:
  cliJudge(args, answer, asObject({}), { withheld: true })
  throw new CheckpointFailure(
    'edge-cli could answer a request that the phone had closed'
  )
}

/** The CLI closes a share before anybody has answered it. */
export async function cliCancelShare(
  ctx: EdgeE2eContext,
  share: PendingShare
): Promise<void> {
  const args = ['cancel-wallet-share', share.shareId]
  cliJudge(args, await ctx.cli(args), asObject({ ok: asValue(true) }), {
    withheld: true
  })
}

/** The state of one of the CLI's shares. */
export async function cliShareState(
  ctx: EdgeE2eContext,
  share: PendingShare
): Promise<PendingShare> {
  return await shareCall(ctx, ['poll-wallet-share', share.shareId])
}

/** Waits until the wallets of a share have arrived, and answers their ids. */
export async function cliWaitForShare(
  ctx: EdgeE2eContext,
  share: PendingShare,
  clock?: WaitClock
): Promise<string[]> {
  const done = await pollUntil(
    async () => await cliShareState(ctx, share),
    ({ state }) =>
      state === 'done' || state === 'error' || state === 'closed'
        ? state
        : undefined,
    {
      timeoutMs: SHARE_MS,
      intervalMs: PEER_POLL_MS,
      failure: ({ state }) =>
        `edge-cli's share is still ${state} after ${SHARE_MS / 1000} s`,
      clock
    }
  )
  if (done !== 'done')
    throw new CheckpointFailure(`edge-cli's share ended as ${done}`)
  const { receivedWalletIds } = await cliShareState(ctx, share)
  await cliOk(ctx, ['wait-for-all-wallets'], asObject({}))
  return receivedWalletIds ?? []
}

/** Fails if the CLI's account holds any of these wallets. */
export async function cliRequireNone(
  ctx: EdgeE2eContext,
  wallets: MadeWallet[]
): Promise<void> {
  const { currencyWallets } = await cliOk(
    ctx,
    ['currency-wallets'],
    asObject({ currencyWallets: asArray(asObject({ walletId: asString })) })
  )
  const held = currencyWallets.map(({ walletId }) => walletId)
  const arrived = wallets.filter(({ walletId }) => held.includes(walletId))
  if (arrived.length > 0)
    throw new CheckpointFailure(
      `edge-cli holds ${arrived
        .map(({ name }) => name)
        .join(', ')}, which nobody shared with it`
    )
}

/** What the CLI's account may do with a wallet, and its sharing history. */
export async function cliSharedWallet(
  ctx: EdgeE2eContext,
  walletId: string
): Promise<CliSharedWallet> {
  const { canSign, sharingState, viewOnly } = await cliOk(
    ctx,
    ['wallet-info', `--wallet-id=${walletId}`],
    asSharedWallet
  )
  const linesOf = (
    records: ReturnType<typeof asShareRecords> = []
  ): SharedAs[] =>
    records.map(({ name, shareType }) => ({ name, mode: shareType }))
  return {
    canSign,
    viewOnly,
    sharedFrom: linesOf(sharingState?.sharedFrom),
    sharedWith: linesOf(sharingState?.sharedWith)
  }
}

/** The bytes the CLI signs, which are no transaction. */
const SIGNED_BYTES = Buffer.from('Edge wallet share').toString('base64')

/**
 * Whether the CLI's account can sign with a Bitcoin wallet's own key, which
 * is what it takes to spend. Nothing is built or sent: it signs a text.
 */
export async function cliCanSign(
  ctx: EdgeE2eContext,
  walletId: string
): Promise<boolean> {
  const publicAddress = await peerAddress(ctx, walletId)
  const args = [
    'sign-bytes',
    `--wallet-id=${walletId}`,
    `--bytes=${SIGNED_BYTES}`,
    `--other-params=${JSON.stringify({ publicAddress })}`
  ]
  const answer = await ctx.cli(args)
  if (
    answer.code === 0 ||
    answer.killed === true ||
    notTheProduct(answer.code, cliErrorCode(answer)) != null
  ) {
    const { signature } = cliJudge(
      args,
      answer,
      asObject({ signature: asString })
    )
    return signature !== ''
  }
  // Any other failure would pass for a refusal:
  if (!/(?:read|view).only/i.test(cliSaid(answer)))
    throw new CheckpointFailure(
      `edge-cli sign-bytes failed, but not for want of a key: ${cliSaid(
        answer
      )}`
    )
  return false
}

/** Fails unless what the CLI holds of a wallet is as expected. */
export function requireShared(
  what: string,
  actual: unknown,
  expected: unknown
): void {
  const [is, should] = [actual, expected].map(value => JSON.stringify(value))
  if (is !== should)
    throw new CheckpointFailure(`${what} is ${is}, not ${should}`)
}

/** Opens a share's link on the phone, up to `landing`. */
export async function openShareLink(
  ctx: EdgeE2eContext,
  share: Pick<PendingShare, 'uri'>,
  landing: string,
  role?: string
): Promise<void> {
  await openAppLink(ctx, appSchemeLinkOf(share.uri), landing, role)
}

/** Answers the nickname prompt an account's first share on a phone raises. */
export async function typeNickname(
  ctx: EdgeE2eContext,
  role?: string
): Promise<void> {
  const device = ctx.device(role)
  await device.assertVisible({
    text: NICKNAME_TITLE,
    timeout: ELEMENT_TIMEOUT_MS
  })
  await tapFirm(device, { id: 'textInputModal.textInput' })
  await device.inputText({ text: PHONE_NAME })
  await tapFirm(device, { text: whole('Submit') })
  await waitGone(ctx, { text: NICKNAME_TITLE }, role)
}

/** On the wallet list, opens the chooser that names the two directions. */
export async function openShareChooser(
  ctx: EdgeE2eContext,
  role?: string
): Promise<void> {
  await tapFirm(ctx.device(role), { id: 'shareButton' })
}

/** Closes the sheet in front with its close button. */
export async function closeSheet(
  ctx: EdgeE2eContext,
  title: string,
  role?: string
): Promise<void> {
  await tapFirm(ctx.device(role), { id: 'modal-close-button' })
  await waitGone(ctx, { text: title }, role)
}

/** On the chooser, has the phone ask for wallets, with a QR code. */
export async function openReceive(
  ctx: EdgeE2eContext,
  role?: string
): Promise<void> {
  const device = ctx.device(role)
  await tapFirm(device, { text: 'Receive shared wallets' })
  await device.assertVisible({ text: RECEIVE_TITLE, timeout: SHARE_MS })
}

/** Accepts the wallets of an offer, and waits until the phone lists them. */
export async function acceptOffer(
  ctx: EdgeE2eContext,
  role?: string
): Promise<void> {
  const device = ctx.device(role)
  await tapFirm(device, { text: whole('Accept') })
  await device.assertVisible({ text: RECEIVED_TITLE, timeout: SHARE_MS })
  await device.waitForAnimationToEnd({})
}

/** On the chooser, opens the scanner, past the warning its first use raises. */
export async function openShareScanner(
  ctx: EdgeE2eContext,
  role?: string,
  clock?: WaitClock
): Promise<void> {
  const device = ctx.device(role)
  await tapFirm(device, { text: 'Share your wallets' })
  const shown = await pollUntil(
    async () => await device.hierarchy(),
    tree => {
      if (findInHierarchy(tree, SCANNER_OPEN) != null) return 'scanner'
      if (hierarchyTexts(tree).some(text => text.includes(SCAM_WARNING)))
        return 'warning'
    },
    {
      timeoutMs: SHARE_MS,
      intervalMs: PEER_POLL_MS,
      failure: () => 'The chooser opened neither the scanner nor its warning',
      clock
    }
  )
  if (shown === 'warning') await acceptScamWarning(ctx, role)
  await device.assertVisible({ ...SCANNER_OPEN, timeout: SHARE_MS })
}

/** On the list of wallets to share, selects these and goes on. */
export async function selectShared(
  ctx: EdgeE2eContext,
  wallets: NamedWallet[],
  role?: string
): Promise<void> {
  const device = ctx.device(role)
  await device.assertVisible({ text: SELECT_TITLE, timeout: SHARE_MS })
  for (const { name, code } of wallets) {
    await tapFirm(device, {
      id: literal(`walletShareSelectRow_${name}_${code}`)
    })
  }
  await tapFirm(device, { text: whole('Next') })
  await device.assertVisible({ text: MODE_TITLE, timeout: ELEMENT_TIMEOUT_MS })
  await device.waitForAnimationToEnd({})
}

/** On the spending switches, turns these on and goes on to the confirmation. */
export async function allowSpending(
  ctx: EdgeE2eContext,
  wallets: NamedWallet[],
  role?: string
): Promise<void> {
  const device = ctx.device(role)
  for (const { name, code } of wallets) {
    await tapFirm(device, {
      id: literal(`walletShareModeSwitch_${name}_${code}`)
    })
  }
  await tapFirm(device, { text: whole('Next') })
  await device.assertVisible({ text: CONFIRM_SLIDE, timeout: SHARE_MS })
  await device.waitForAnimationToEnd({})
}

const SLIDER_THUMB = { id: 'confirmSliderThumb' }

/**
 * How near the screen's left edge the finger lifts, as a share of its width,
 * and how long it takes. The thumb starts to follow only after the finger has
 * moved a little, and a slider that stops short goes back, so this leaves room
 * on a phone whose slider spans nearly the whole screen.
 */
const SLIDE_END = 0.03
const SLIDE_MS = 800

/** Slides the confirmation's slider to its end. */
export async function slideToShare(
  ctx: EdgeE2eContext,
  role?: string
): Promise<void> {
  const device = ctx.device(role)
  const tree = await device.hierarchy()
  const thumb = findInHierarchy(tree, SLIDER_THUMB)
  if (thumb == null) throw notInHierarchy(SLIDER_THUMB.id)
  if (thumb.bounds == null) throw noBounds(SLIDER_THUMB.id)
  const size = await device.screenSize()
  if (size == null) throw noBounds('the screen')
  const { x, y, width, height } = thumb.bounds
  const startX = Math.round(x + width / 2)
  const startY = Math.round(y + height / 2)
  await device.swipe({
    startX,
    startY,
    endX: Math.round(size.width * SLIDE_END),
    endY: startY,
    duration: SLIDE_MS
  })
}

/** Backs out of the confirmation, so that nothing is sent. */
export async function cancelConfirmation(
  ctx: EdgeE2eContext,
  role?: string
): Promise<void> {
  await tapFirm(ctx.device(role), { text: whole('Cancel') })
  await waitGone(ctx, { text: CONFIRM_SLIDE }, role)
}

/** Closes a summary or a history with its OK. */
export async function closeWithOk(
  ctx: EdgeE2eContext,
  title: string,
  role?: string
): Promise<void> {
  await tapFirm(ctx.device(role), { text: whole('OK') })
  await waitGone(ctx, { text: title }, role)
}

/** On the wallet's own scene, opens its sharing history. */
export async function openShareHistory(
  ctx: EdgeE2eContext,
  role?: string
): Promise<void> {
  const device = ctx.device(role)
  await tapFirm(device, SHARED_PILL)
  await device.assertVisible({
    text: HISTORY_TITLE,
    timeout: ELEMENT_TIMEOUT_MS
  })
  await device.waitForAnimationToEnd({})
}

/** Waits for the phone to say that a request was closed, and clears the message. */
export async function waitForClosedRequest(
  ctx: EdgeE2eContext,
  role?: string,
  clock?: WaitClock
): Promise<void> {
  const device = ctx.device(role)
  await pollUntil(
    async () => hierarchyTexts(await device.hierarchy()),
    texts => texts.find(text => text.includes(CLOSED_REQUEST)),
    {
      timeoutMs: SHARE_MS,
      intervalMs: PEER_POLL_MS,
      failure: () => 'The phone did not say that the request was closed',
      clock
    }
  )
  await tapFirm(device, DROPDOWN_CLOSE)
  await waitGone(ctx, DROPDOWN_CLOSE, role)
}
